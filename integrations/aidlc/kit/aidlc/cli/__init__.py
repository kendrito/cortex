"""AIDLC kit — portable AI Development Life Cycle.

This package is the runnable surface of the kit. Invoke via:

    python aidlc/cli <command> [options]

Commands:
    init        Scaffold AIDLC into a new project (interactive)
    retrofit    Onramp for existing projects (orphan baseline, component scan)
    resolve     Expand "auto" values in aidlc.config.toml to their resolved literals
    check       Run all enabled gates against the current state
    log         Prompt-log hook handler (called by Claude Code hooks)

Stdlib-only. Python 3.11+ (for tomllib).
"""

__version__ = "0.2.0"
