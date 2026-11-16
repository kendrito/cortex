"""Keep a test runner from collecting the kit's examples (Task 107).

The examples ship inside `aidlc/` with the lifecycle, and the reference
stack carries its own `tests/`. A consumer who runs `pytest` from their
repository root would otherwise collect them as the project's tests. The
kit runs the stack's suite on purpose, from a copy, where this file is
not an ancestor.
"""

collect_ignore_glob = ["*"]
