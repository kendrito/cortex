# Reference stack

A deliberately small Python + React + SQLite application, used by
`tests/test_reference_workflow.py` to prove the orchestration layer end to end.

It is a **fixture**, not a demo. Every file exists because some assertion needs
it, and it is kept small on purpose — a large fixture makes an E2E failure
expensive to diagnose, and the point of this one is that when it breaks you can
read the whole thing.

```
db/schema.sql      one table, one constraint
src/api.py         one endpoint over that table, stdlib only
web/src/App.tsx    one component consuming the contract
tests/test_api.py  the behaviour the contract promises
docs-contract.md   what both sides code against
```

The test copies `docs-contract.md` into its run copy at `docs/contract.md`,
and the agents are given it from there.

## Why it has no dependencies

Determinism. `pip install` in a test is a network call, a version resolution,
and a platform difference — three ways for an assertion about the orchestrator
to fail for reasons that have nothing to do with the orchestrator. The Python
side is standard library only, and the React and SQL files are checked for
shape rather than executed.

## What it is used to prove

- Three specialists with disjoint scopes work in parallel from one contract.
- Each receives only its own context; the database agent never sees the
  frontend's internals.
- A seeded failure drives a bounded repair loop that terminates.
- A run interrupted mid-flight resumes without repeating a completed node.
- Reviewers cannot see each other's findings.

The seeded defect lives in `src/api.py` behind `SEEDED_DEFECT`, so the fixture
can be run in either state without editing it.
