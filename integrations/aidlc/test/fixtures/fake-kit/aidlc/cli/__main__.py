"""A stand-in for an AIDLC kit CLI, written for Cortex's tests.

It honours only the command-line contract the Cortex integration relies on (commands,
flags, stdin payloads and exit codes) and records every call, so tests can check what
Cortex ran without a real kit. Behaviour switches come from FAKE_AIDLC_* variables.
"""
import json
import os
import sys
from pathlib import Path


def record(entry):
    path = os.environ.get("FAKE_AIDLC_RECORD")
    if path:
        with open(path, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry) + "\n")


def payload():
    try:
        return json.loads(sys.stdin.read() or "{}")
    except ValueError:
        return {}


def main(argv):
    root = None
    if argv[:1] == ["--root"]:
        root, argv = argv[1], argv[2:]
    record({"argv": argv, "root": root, "isolated": bool(sys.flags.isolated),
            "project_dir": os.environ.get("CLAUDE_PROJECT_DIR")})
    if os.environ.get("FAKE_AIDLC_CRASH_ALL"):
        raise RuntimeError("fake kit crashed")
    cmd, rest = (argv[0], argv[1:]) if argv else ("", [])
    if cmd == "--version":
        print("aidlc 9.9.9-fake")
        return 0
    if cmd == "init":
        target = Path(rest[rest.index("--target") + 1])
        if "--dry-run" in rest:
            print("adoption plan: mode=governance")
            print("  capabilities detected: analysis, review")
            for name in ("aidlc/README.md", "aidlc/core/gates.yml", "aidlc/cli/__main__.py"):
                print(f"  create    {name}  — governance mode")
            print("  3 create")
            print()
            print("Dry run — nothing was written. Re-run without --dry-run to apply.")
            return 0
        (target / "aidlc").mkdir(parents=True, exist_ok=True)
        (target / "aidlc" / "aidlc.config.toml").write_text("[project]\nname = 'fake'\n", encoding="utf-8")
        print("aidlc init: installing kit into", target)
        print("  installed 3 kit file(s) for mode=governance")
        return 0
    if cmd == "status":
        print(json.dumps({"schema_version": 1, "profile": "minimal", "gates": {"G-PLN": "soft"}}))
        return 0
    if cmd == "resume":
        if "--brief" in rest:
            print("AIDLC resume (brief) - fake\nIn-flight tasks (0):")
        else:
            print(json.dumps({"tasks": [], "next": {"agent": [], "human": []}}))
        return 0
    if cmd == "check":
        gate = rest[rest.index("--gate") + 1] if "--gate" in rest else None
        print(json.dumps({"gates": [{"gate": gate or "all", "status": "PASS"}]}))
        return 0
    if cmd == "log":
        event = payload()
        log = Path(root or ".") / "aidlc" / "prompt" / "fake-log.jsonl"
        log.parent.mkdir(parents=True, exist_ok=True)
        with open(log, "a", encoding="utf-8") as handle:
            handle.write(json.dumps({"action": rest[0], "event": event}) + "\n")
        return 0
    if cmd == "review":
        action = rest[0]
        event = payload()
        tool_input = event.get("tool_input") or {}
        command = tool_input.get("command") or ""
        if action == "guard":
            if "CRASH" in command:
                raise RuntimeError("guard crashed")
            if "review approve" in command:
                print("AIDLC policy denied this tool call: fake approval rule", file=sys.stderr)
                return 2
            if "aidlc/reviews" in (tool_input.get("file_path") or "").replace("\\", "/"):
                print("AIDLC policy denied this tool call: fake review-record rule", file=sys.stderr)
                return 2
            return 0
        if action == "push-guard":
            if os.environ.get("FAKE_AIDLC_BLOCK_PUSH") and "git push" in command:
                print("aidlc review: blocking push/merge (fake)", file=sys.stderr)
                return 2
            return 0
        if action == "stop-guard":
            if os.environ.get("FAKE_AIDLC_STOP_BLOCK") and not event.get("stop_hook_active"):
                print(json.dumps({"decision": "block", "reason": "fake: review missing"}))
            return 0
    print(f"fake aidlc: unsupported {argv}", file=sys.stderr)
    return 64


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
