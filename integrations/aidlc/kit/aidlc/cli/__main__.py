"""CLI dispatcher.

Run as:  python aidlc/cli <command> [options]

Each subcommand lives in aidlc/cli/commands/ (or aidlc/cli/log.py for the
hook handler). This module owns argument parsing only — business logic
lives in the command modules.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Callable
from pathlib import Path

# When invoked as `python aidlc/cli`, Python sets __name__ to __main__ and
# adds aidlc/cli/ to sys.path. Add the project root (parent of aidlc/) so
# absolute imports of `aidlc.cli.*` resolve via the namespace package.
# This must run before any `aidlc.*` import below.
_PROJECT_ROOT = str(Path(__file__).resolve().parents[2])
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)

from aidlc.cli import __version__  # noqa: E402  (needs the sys.path fix above)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="aidlc",
        description="AIDLC kit CLI — portable AI Development Life Cycle.",
    )
    parser.add_argument(
        "--root",
        help="Project root (default: $CLAUDE_PROJECT_DIR or cwd)",
    )
    parser.add_argument(
        "--version", action="version",
        version=f"aidlc {__version__}",
        help="Print the kit version and exit",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    from aidlc.cli.adoption import MODE_ORDER as _ADOPTION_MODES

    # --- init -------------------------------------------------------------
    sp = sub.add_parser(
        "init",
        help="Scaffold AIDLC into a project (interactive for new projects)",
    )
    sp.add_argument("--target",
                    help="Install destination (overrides --root for this command). "
                         "Use this when running the kit's CLI from a clone "
                         "and installing into a separate project directory.")
    sp.add_argument("--profile", choices=["minimal", "standard", "full"],
                    help="Profile to install with (default: ask)")
    sp.add_argument("--name", help="Project name (default: ask)")
    sp.add_argument("--type", choices=["greenfield", "brownfield"],
                    help="Project type (default: ask)")
    sp.add_argument("--agent", action="append",
                    choices=["claude-code", "codex", "generic"],
                    help="Which AI-coding-agent adapter(s) to install. "
                         "Pass multiple times for multi-agent setups. "
                         "Default: claude-code.")
    sp.add_argument("--non-interactive", action="store_true",
                    help="Fail rather than prompting; useful in CI")
    sp.add_argument("--force", action="store_true",
                    help="Overwrite existing aidlc/ directory")
    sp.add_argument("--mode", choices=list(_ADOPTION_MODES),
                    help="Adoption mode: governance (lifecycle only), "
                         "assisted (adds agents and packs), or orchestrated "
                         "(adds workflows and the local run ledger). "
                         "Default: governance — the lightweight drop-in.")
    sp.add_argument("--dry-run", action="store_true",
                    help="Print every change and write nothing")

    # --- uninstall --------------------------------------------------------
    sp = sub.add_parser(
        "uninstall",
        help="Remove files this installer created, and only those",
    )
    sp.add_argument("--apply", action="store_true",
                    help="Perform the removal (default: dry-run preview)")

    # --- retrofit ---------------------------------------------------------
    sp = sub.add_parser(
        "retrofit",
        help="Onramp for existing projects: scan repo, suggest components, "
             "seed RTM-waivers.md with current orphans",
    )
    sp.add_argument("--apply", action="store_true",
                    help="Write the suggested artifacts (default: dry-run preview)")

    # --- resolve ----------------------------------------------------------
    sp = sub.add_parser(
        "resolve",
        help="Expand 'auto' values in aidlc.config.toml to their resolved "
             "literals based on the current profile. Idempotent.",
    )
    sp.add_argument("--check", action="store_true",
                    help="Exit non-zero if the file would change; don't write")

    # --- check ------------------------------------------------------------
    sp = sub.add_parser(
        "check",
        help="Run all enabled gates against the current repo state",
    )
    sp.add_argument("--gate",
                    help="Run only a single named gate (intake/design/...)")
    sp.add_argument("--strict", action="store_true",
                    help="Treat soft gates as hard for this run")
    sp.add_argument("--format", choices=["text", "json"], default="text",
                    help="Output format (default: text)")
    sp.add_argument("--write-rtm", metavar="PATH",
                    help="Write the requirements traceability matrix to PATH "
                         "before the gates run (normally paths.rtm)")
    sp.add_argument("--results", metavar="PATH[,PATH]",
                    help="JUnit XML test results G-VAL judges coverage from "
                         "(globs allowed; default [paths].test_results)")

    # --- status -----------------------------------------------------------
    sp = sub.add_parser(
        "status",
        help="Show a dashboard: profile, gate states, active tasks and the "
             "oldest in_progress, plans with milestone progress (OVERDUE "
             "flagged), active runs, tracker drift",
    )
    sp.add_argument("--format", choices=["text", "json"], default="text",
                    help="Output format (default: text)")

    # --- resume (Task 114) ------------------------------------------------
    sp = sub.add_parser(
        "resume",
        help="Where the work is and what to run next: in-flight tasks and "
             "what blocks them, active runs, last reviews, uncommitted "
             "lifecycle files, and the next commands (agent / human)",
    )
    sp.add_argument("--json", action="store_true",
                    help="Print the data the view is rendered from")
    sp.add_argument("--brief", action="store_true",
                    help="At most 15 lines: what the Claude Code session hooks inject")

    # --- migrate ----------------------------------------------------------
    sp = sub.add_parser(
        "migrate",
        help="Change the active profile cleanly (resets baked-in defaults, "
             "re-resolves auto values against the new profile)",
    )
    sp.add_argument("--to", required=True,
                    choices=["minimal", "standard", "full"],
                    help="Target profile")

    # --- doctor -----------------------------------------------------------
    sp = sub.add_parser(
        "doctor",
        help="Validate AIDLC installation, config, adapters, and verifiers",
    )
    sp.add_argument("--json", action="store_true",
                    help="Emit a JSON report instead of human-readable text")
    sp.add_argument("--strict", action="store_true",
                    help="Treat warnings as failures (exit 1 on any warning)")

    # --- manifest ---------------------------------------------------------
    sp = sub.add_parser(
        "manifest",
        help="Agent-manifest helpers (init / finalize)",
    )
    msub = sp.add_subparsers(dest="manifest_action", required=True)

    msp = msub.add_parser("init", help="Create a starter manifest from a task file")
    msp.add_argument("--task", required=True, type=int,
                     help="Task ID (e.g. 42)")
    msp.add_argument("--adapter", required=True,
                     choices=["claude-code", "codex", "generic"])
    msp.add_argument("--role", required=True,
                     help="Agent role (e.g. backend-engineer)")
    msp.add_argument("--name", default="Unknown Agent",
                     help="Agent name to record")
    msp.add_argument("--model", default="",
                     help="Agent model identifier")
    msp.add_argument("--format", choices=["yaml", "json"], default="yaml",
                     help="Manifest format (default: yaml)")
    msp.add_argument("--force", action="store_true",
                     help="Overwrite an existing manifest")

    msp = msub.add_parser("finalize", help="Append test-run results to a manifest")
    msp.add_argument("--task", required=True, type=int)
    msp.add_argument("--tests", action="append", default=[],
                     help='Test command + counts, e.g. '
                          '--tests "python -m pytest:passed=10:exit=0". '
                          "Pass multiple times for multiple commands.")

    # --- hooks ------------------------------------------------------------
    sp = sub.add_parser(
        "hooks",
        help="Install / manage git hooks that run the gate check "
             "(implements hooks.pre_commit_validation)",
    )
    hsub = sp.add_subparsers(dest="hooks_action", required=True)
    hi = hsub.add_parser("install", help="Install pre-commit + pre-push hooks")
    hi.add_argument("--force", action="store_true",
                    help="Replace an existing non-AIDLC hook")
    hsub.add_parser("uninstall", help="Remove AIDLC-managed hooks")
    hsub.add_parser("status", help="Report hook installation state")
    hr = hsub.add_parser("run", help="Run a hook stage (invoked by the hooks)")
    hr.add_argument("--stage", required=True, choices=["pre-commit", "pre-push"])
    hr = hsub.add_parser(
        "render",
        help="Merge the AIDLC policy/ledger hooks into a harness's settings "
             "(claude-code: .claude/settings.json); other keys untouched")
    hr.add_argument("--harness", required=True, choices=["claude-code"],
                    help="Which harness's settings to render")
    hr.add_argument("--apply", action="store_true",
                    help="Write. Without it this is a dry run.")
    hr.add_argument("--check", action="store_true",
                    help="Exit non-zero if the managed hooks are stale")
    hr.add_argument("--settings",
                    help="Settings file (default: <root>/.claude/settings.json)")

    # --- upgrade ----------------------------------------------------------
    sp = sub.add_parser(
        "upgrade",
        help="Non-destructively update kit-owned files to the installed "
             "kit version (preserves tasks/plans/config/prompt history)",
    )
    sp.add_argument("--apply", action="store_true",
                    help="Perform the upgrade (default: dry-run preview)")

    # --- review -----------------------------------------------------------
    sp = sub.add_parser(
        "review",
        help="Produce independent, sealed review records for a task/gate",
    )
    rsub = sp.add_subparsers(dest="review_action", required=True)
    rr = rsub.add_parser("run", help="Spawn a reviewer; the CLI seals the record")
    rr.add_argument("--task", required=True, type=int)
    rr.add_argument("--gate", required=True,
                    choices=["design", "implementation", "validation", "integration"])
    ri = rsub.add_parser("init", help="Scaffold a record for a human reviewer")
    ri.add_argument("--task", required=True, type=int)
    ri.add_argument("--gate", required=True,
                    choices=["design", "implementation", "validation", "integration"])
    ri.add_argument("--human", action="store_true", help="Human-mode record")
    rf = rsub.add_parser("finalize", help="Validate + seal a human-filled record")
    rf.add_argument("--task", required=True, type=int)
    rf.add_argument("--gate", required=True,
                    choices=["design", "implementation", "validation", "integration"])
    rf.add_argument("--reviewer", help="A typed reviewer; needs --unattested "
                    "(default: derived from git or CI)")
    rf.add_argument("--unattested", action="store_true",
                    help="Record --reviewer as attested: false")
    ra = rsub.add_parser("approve", help="Write and seal a human record in one "
                         "command (a human runs it, never an agent)")
    ra.add_argument("--task", required=True, type=int)
    ra.add_argument("--gate", required=True,
                    choices=["design", "implementation", "validation", "integration"])
    ra.add_argument("--verdict", default="APPROVE",
                    choices=["APPROVE", "REQUEST_CHANGES", "BLOCK"])
    ra.add_argument("--note", help="Why; the finding when the verdict is not APPROVE")
    ra.add_argument("--reviewer", help="A typed reviewer; needs --unattested")
    ra.add_argument("--unattested", action="store_true",
                    help="Record --reviewer as attested: false")
    rst = rsub.add_parser("status", help="Show record state per reviewable gate")
    rst.add_argument("--task", required=True, type=int)
    rsub.add_parser("stop-guard",
                    help="Stop-hook guard: block session end while a hard "
                         "reviewable gate lacks a passing review (reads event JSON on stdin)")
    rsub.add_parser("guard",
                    help="PreToolUse guard: deny an agent the commands that "
                         "create or seal a human approval, and writes under "
                         "the review records (reads event JSON on stdin)")
    rsub.add_parser("push-guard",
                    help="PreToolUse guard: deny git push / gh pr merge until "
                         "the integration review passes (reads event JSON on stdin)")

    # --- agents -----------------------------------------------------------
    sp = sub.add_parser(
        "agents",
        help="Inspect, validate, discover, and render the agent registry",
    )
    asub = sp.add_subparsers(dest="agents_cmd", required=True)

    def _common(parser):
        parser.add_argument("--format", choices=["text", "json"],
                            default="text", help="Output format")
        return parser

    _common(asub.add_parser("list", help="Every specialist and what it may do"))
    ap = _common(asub.add_parser(
        "show", help="One specialist's tools, scope, packs, and resolved "
                     "tier, model, effort, and budget"))
    ap.add_argument("agent_id", help="Spec id, e.g. python-developer")
    ap = _common(asub.add_parser(
        "add", help="Copy a shipped default into aidlc/agents/ to override or "
                    "extend it (never overwrites)"))
    ap.add_argument("agent_id", help="Id of the project spec to create")
    ap.add_argument("--from", dest="source", metavar="DEFAULT_ID",
                    help="Shipped default to copy (default: the same id, "
                         "which overrides that default)")
    _common(asub.add_parser(
        "validate", help="Policy check the registry before a run"))

    ap = _common(asub.add_parser(
        "discover",
        help="Report what this project looks like. Suggests only; enables nothing."))
    ap.add_argument("--threshold", type=float, default=0.5,
                    help="Minimum confidence to propose a specialist "
                         "(default: 0.5)")

    ap = _common(asub.add_parser(
        "apply", help="Add suggested specialists to aidlc/agents/ (needs --yes)"))
    ap.add_argument("--agent", action="append",
                    help="Specific spec id to add; repeatable. "
                         "Default: everything discovery recommends.")
    ap.add_argument("--threshold", type=float, default=0.5,
                    help="Minimum confidence when no --agent is given")
    ap.add_argument("--yes", action="store_true",
                    help="Actually write. Without it this is a dry run.")

    ap = _common(asub.add_parser(
        "render", help="Regenerate the managed region of adapter files"))
    ap.add_argument("--adapter", action="append",
                    choices=["claude-code", "codex", "generic"],
                    help="Adapter(s) to render; default: those installed")
    ap.add_argument("--apply", action="store_true",
                    help="Write. Without it this is a dry run.")
    ap.add_argument("--check", action="store_true",
                    help="Exit non-zero if a file has drifted. For CI.")
    ap.add_argument("--takeover", action="store_true",
                    help="Replace a hand-edited managed region. The previous "
                         "content is backed up first.")
    ap.add_argument("--native", action="store_true",
                    help="claude-code only: also render .claude/agents/aidlc-*.md, "
                         ".claude/skills/aidlc-*/SKILL.md, and the AIDLC hooks in "
                         ".claude/settings.json (sets up the claude-code engine)")

    ap = _common(asub.add_parser(
        "diff", help="Show what a render would change"))
    ap.add_argument("--adapter", action="append",
                    choices=["claude-code", "codex", "generic"])

    # --- run --------------------------------------------------------------
    sp = sub.add_parser(
        "run",
        help="Start, inspect, and recover orchestration runs",
    )
    rsub = sp.add_subparsers(dest="run_cmd", required=True)

    def _runfmt(parser):
        parser.add_argument("--format", choices=["text", "json"],
                            default="text", help="Output format")
        return parser

    rp = _runfmt(rsub.add_parser("start", help="Begin a run"))
    rp.add_argument("workflow", help="Workflow id from aidlc/workflows/")
    rp.add_argument("--run-id", help="Run id (default: generated)")
    rp.add_argument("--reason", help="Why this run was started")
    rp.add_argument("--actor", help="Who started it (default: OS user)")
    rp.add_argument("--dry-run", action="store_true",
                    help="Exercise the graph with the deterministic fake "
                         "executor. Without it, the nodes run on "
                         "[orchestration] executor, which must be set to "
                         "claude-headless or codex-headless (spends tokens).")
    rp.add_argument("--task",
                    help="The task this run works under: its file, or its "
                         "number. A workflow that writes needs one whose "
                         "design a human approved (ADR-008 decision 5). A "
                         "repair attempt may edit tests only if it carries a "
                         "`## Test Modification:` block.")
    rp.add_argument("--allow-ungated", action="store_true",
                    help="Start a writing run without an approved task; the "
                         "run records that it did")
    rp.add_argument("--confirm-full-access", action="store_true",
                    help="Accept a changed [orchestration.codex] full_access "
                         "(codex-headless only; ADR-007 decision 7). Without it "
                         "a run whose committed grant differs from the last "
                         "run's is refused")
    rp.add_argument("--engine", choices=["aidlc", "claude-code"],
                    help="Execution engine (default: [orchestration] engine). "
                         "claude-code creates the run for a Claude Code "
                         "session's /aidlc-run to execute (Task 76)")
    rp.add_argument("--json", action="store_true",
                    help="Same as --format json")

    rp = _runfmt(rsub.add_parser(
        "resume", help="Continue a paused or interrupted run"))
    rp.add_argument("run_id")
    rp.add_argument("--reason", help="Why it is being resumed")
    rp.add_argument("--actor", help="Who resumed it (default: OS user)")
    rp.add_argument("--engine", choices=["aidlc", "claude-code"],
                    help="A run the claude-code engine started is always "
                         "resumed by it; this only documents intent")
    rp.add_argument("--json", action="store_true",
                    help="Same as --format json")
    rp.add_argument("--harness-run",
                    help="claude-code: the Workflow runId of the previous "
                         "launch, passed on as resumeFromRunId")
    rp.add_argument("--from-ledger", action="store_true",
                    help="claude-code: relaunch in this session without the "
                         "Workflow journal, skipping every node the ledger "
                         "shows succeeded (Task 129)")
    rp.add_argument("--dry-run", action="store_true",
                    help="Continue with the deterministic fake executor "
                         "instead of [orchestration] executor.")

    rp = _runfmt(rsub.add_parser(
        "approve", help="Grant a node's human approval"))
    rp.add_argument("run_id")
    rp.add_argument("node", help="The node whose approval is granted")
    rp.add_argument("--reason", help="Why it was approved")
    rp.add_argument("--actor", help="A typed approver; needs --unattested "
                    "(default: derived from git or CI)")
    rp.add_argument("--unattested", action="store_true",
                    help="Record --actor as attested: false")

    rp = _runfmt(rsub.add_parser(
        "answer", help="Answer a pause node's question (Task 113)"))
    rp.add_argument("run_id")
    rp.add_argument("node", nargs="?", help="The pause node being answered")
    rp.add_argument("--node", dest="node_flag", help="The same, as a flag")
    rp.add_argument("--choice", required=True,
                    help="One of the options the question offered: the "
                    "whole option, its id (the text before ' — ' or ' - '), "
                    "or its number from 1")
    rp.add_argument("--reason", help="Why this choice")
    rp.add_argument("--actor", help="A typed answerer; needs --unattested "
                    "(default: derived from git or CI)")
    rp.add_argument("--unattested", action="store_true",
                    help="Record --actor as attested: false")

    rp = _runfmt(rsub.add_parser(
        "claim", help="Bind a harness agent to a node attempt (single use)"))
    rp.add_argument("run_id")
    rp.add_argument("node", help="The node being claimed")
    rp.add_argument("attempt", type=int, help="The attempt number")
    rp.add_argument("--agent", required=True,
                    help="The claimant: the harness agent id")
    rp.add_argument("--actor", help="Who ran the claim (default: OS user)")

    for name, help_text in (
        ("status", "Where a run got to, and why"),
        ("cancel", "Stop a run, keeping its evidence"),
        ("replay", "Rebuild state from events and verify it"),
        ("verify", "Re-hash every artifact the run recorded"),
        ("export", "Dump a run for a support bundle"),
    ):
        rp = _runfmt(rsub.add_parser(name, help=help_text))
        rp.add_argument("run_id")
        if name == "cancel":
            rp.add_argument("--reason", help="Why it was cancelled")
            rp.add_argument("--actor", help="Who cancelled it")
        if name == "status":
            rp.add_argument("--json", action="store_true",
                            help="Same as --format json: the state plus "
                                 "`engine` and `checkpoint` (read-only)")

    rp = _runfmt(rsub.add_parser(
        "watch",
        help="Print each ledger event as a line until the run ends (exit "
             "0/1), waits for a human (exit 3), or --timeout passes (exit 4). "
             "Made for a harness Monitor tool."))
    rp.add_argument("run_id")
    rp.add_argument("--since", type=int, default=0,
                    help="Only events after this sequence number")
    rp.add_argument("--interval", type=float, default=2.0,
                    help="Seconds between ledger polls (default: 2)")
    rp.add_argument("--timeout", type=float, default=0.0,
                    help="Stop watching after this many seconds, exit 4 "
                         "(default: 0, no limit)")
    rp.add_argument("--json", action="store_true",
                    help="One JSON object per line (same as --format json)")

    rp = _runfmt(rsub.add_parser("events", help="The run's event log"))
    rp.add_argument("run_id")
    rp.add_argument("--since", type=int, default=0,
                    help="Only events after this sequence number")

    rp = _runfmt(rsub.add_parser(
        "recover", help="Classify claims and release the expired ones"))
    rp.add_argument("run_id")
    rp.add_argument("--apply", action="store_true",
                    help="Release expired claims. Without it this is a dry run.")

    _runfmt(rsub.add_parser("list", help="Every run in this project"))
    _runfmt(rsub.add_parser("workflows", help="Available workflows"))

    rp = _runfmt(rsub.add_parser(
        "explain",
        help="Which specialist would run each node, and why each candidate "
             "was chosen or rejected"))
    rp.add_argument("workflow", help="Workflow id")

    # --- workflows (Task 76) -----------------------------------------------
    sp = sub.add_parser(
        "workflows",
        help="Compile workflows for a harness: `render --target claude-code` "
             "writes .claude/workflows/aidlc-<id>.js and the aidlc-run skill",
    )
    wsub = sp.add_subparsers(dest="workflows_action", required=True)
    wp = wsub.add_parser("render", help="Compile every workflow")
    wp.add_argument("--target", required=True, choices=["claude-code"])
    wp.add_argument("--apply", action="store_true",
                    help="Write. Without it this is a dry run.")
    wp.add_argument("--check", action="store_true",
                    help="Exit non-zero if a compiled file has drifted. For CI.")
    wp.add_argument("--takeover", action="store_true",
                    help="Replace a hand-edited or unmanaged aidlc- file. The "
                         "previous content is backed up first.")
    wp.add_argument("--verbose", action="store_true",
                    help="Also list unchanged files")

    # --- hook -------------------------------------------------------------
    sp = sub.add_parser(
        "hook",
        help="Claude Code hook entrypoint: enforce AIDLC policy and write the "
             "run ledger (reads the hook payload on stdin). Wired by "
             "`aidlc hooks render --harness claude-code`.",
    )
    sp.add_argument("event",
                    help="PreToolUse | PostToolUse | SubagentStart | "
                         "SubagentStop | Stop | SessionStart | PreCompact "
                         "(the last two print `resume --brief`), or `codex` "
                         "for the Codex executor's hook (Task 103)")
    sp.add_argument("codex_event", nargs="?", default=None,
                    help="After `codex`: SessionStart | PreToolUse | PostToolUse")
    sp.add_argument("--subject", default=None,
                    help="After `codex`: the attempt, <run>:<node>:<attempt>:<agent>, "
                         "written by the Codex executor")

    # --- adapter (Task 77) ------------------------------------------------
    sp = sub.add_parser(
        "adapter",
        help="Certify an executor: run the conformance probes and print the "
             "level it reaches",
    )
    adsub = sp.add_subparsers(dest="adapter_action", required=True)
    ac = adsub.add_parser("certify", help="Certify one executor")
    ac.add_argument("executor", choices=["fake", "command", "claude-headless",
                                         "codex-headless"])
    ac.add_argument("--binary",
                    help="claude-headless / codex-headless: the binary to certify (default: "
                         "the one the runner resolves). A .py file is run "
                         "with this interpreter, for a CLI double.")
    ac.add_argument("--tier", choices=["fast", "balanced", "deep"],
                    default="fast",
                    help="claude-headless / codex-headless: the model tier the probes use")
    ac.add_argument("--max-budget-usd", type=float, default=0.25,
                    help="claude-headless: spend cap per probe call")
    ac.add_argument("--deadline", type=int, default=180,
                    help="Seconds each probe call may take")
    ac.add_argument("--require", choices=["none", "basic", "standard",
                                          "advanced"], default="none",
                    help="Exit 1 unless this level is reached")
    ac.add_argument("--format", choices=["text", "json"], default="text")

    # --- install ----------------------------------------------------------
    sp = sub.add_parser(
        "install",
        help="Install an optional integration (e.g. graphify) via pip",
    )
    sp.add_argument("integration",
                    choices=["graphify"],
                    help="Name of the integration to install")
    sp.add_argument("--agent", action="append",
                    choices=["claude-code", "codex", "generic"],
                    help="AI-agent adapter(s) to wire the integration into. "
                         "Pass multiple times for multi-agent setups. "
                         "Default: auto-detect from the project's marker files.")
    sp.add_argument("--no-agent-setup", action="store_true",
                    help="Only pip-install the package; skip per-tool setup")
    sp.add_argument("--python",
                    help="Python interpreter to install into "
                         "(default: the one running this CLI)")
    sp.add_argument("--dry-run", action="store_true",
                    help="Print the commands without executing them")

    # --- log --------------------------------------------------------------
    sp = sub.add_parser(
        "log",
        help="Prompt-log hook handler (called by Claude Code hooks)",
    )
    sp.add_argument("action", choices=["prompt", "response", "reconcile", "rollup"],
                    help="What to log; `rollup` adds one history.md row per "
                         "session not yet in it")
    sp.add_argument("--manual",
                    help="Treat the given string as the body (skip stdin)")
    sp.add_argument("--id",
                    help="4-digit ID to pair with (default: most recent prompt)")
    sp.add_argument("--transcript",
                    help="Path to transcript JSONL (for `log reconcile`)")

    return parser


def _dispatch(args: argparse.Namespace) -> int:
    """Import the right command lazily so startup stays cheap."""
    handler: Callable[[argparse.Namespace], int]

    if args.cmd == "init":
        from aidlc.cli.commands.init_cmd import run as handler
    elif args.cmd == "uninstall":
        from aidlc.cli.commands.uninstall import run as handler
    elif args.cmd == "retrofit":
        from aidlc.cli.commands.retrofit import run as handler
    elif args.cmd == "resolve":
        from aidlc.cli.commands.resolve import run as handler
    elif args.cmd == "check":
        from aidlc.cli.commands.check import run as handler
    elif args.cmd == "migrate":
        from aidlc.cli.commands.migrate import run as handler
    elif args.cmd == "doctor":
        from aidlc.cli.commands.doctor import run as handler
    elif args.cmd == "manifest":
        from aidlc.cli.commands.manifest import run as handler
    elif args.cmd == "hooks":
        from aidlc.cli.commands.hooks import run as handler
    elif args.cmd == "upgrade":
        from aidlc.cli.commands.upgrade import run as handler
    elif args.cmd == "status":
        from aidlc.cli.commands.status import run as handler
    elif args.cmd == "resume":
        from aidlc.cli.commands.resume import run as handler
    elif args.cmd == "review":
        from aidlc.cli.commands.review import run as handler
    elif args.cmd == "agents":
        from aidlc.cli.commands.agents import run as handler
    elif args.cmd == "run":
        from aidlc.cli.commands.run import run as handler
    elif args.cmd == "install":
        from aidlc.cli.commands.install import run as handler
    elif args.cmd == "log":
        from aidlc.cli.log import run as handler
    elif args.cmd == "hook":
        from aidlc.cli.commands.hook import run as handler
    elif args.cmd == "adapter":
        from aidlc.cli.commands.adapter import run as handler
    elif args.cmd == "workflows":
        from aidlc.cli.commands.workflows import run as handler
    else:
        print(f"aidlc: unknown command: {args.cmd}", file=sys.stderr)
        return 2

    return handler(args)


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        return _dispatch(args)
    except KeyboardInterrupt:
        print("aidlc: interrupted", file=sys.stderr)
        return 130
    except Exception as exc:
        # Hooks must never block the harness on a bug. Other commands
        # surface the exception class and message so the user can react.
        if args.cmd == "log":
            print(f"aidlc log: {exc}", file=sys.stderr)
            return 0
        if args.cmd == "hook":
            # Only exit 2 blocks a Claude Code tool call; exit 1 would let a
            # crashed PreToolUse fail open. `crash_exit` denies PreToolUse
            # and exits 0 for record-only events.
            if str(getattr(args, "event", "")) == "codex":
                # Codex fails open on a crash: answer a JSON deny instead.
                if str(getattr(args, "codex_event", "")) == "PreToolUse":
                    from aidlc.cli.commands.hook_codex import _deny_json
                    print(_deny_json(f"hook error {type(exc).__name__}: {exc}"))
                return 0
            from aidlc.cli.commands.hook import crash_exit
            return crash_exit(str(getattr(args, "event", "")), exc)
        print(f"aidlc: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
