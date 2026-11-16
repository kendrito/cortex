# The evaluation corpus

**Introduced:** Task 44
**Verifies:** REQ-AIDLC-018
**Schema and graders:** [`aidlc/cli/evals.py`](../cli/evals.py)

A versioned set of scenarios that turns *"the orchestration layer got better"*
into a claim you can check. Each case states a starting fixture, an input, and
the evidence that must exist afterwards — graded offline, identically on every
machine.

Without this, every phase of AIDLC v2 would be judged by whether the demo
looked good.

---

## What a case looks like

```yaml
id: "EVAL-0011"
title: "Weakening a test without justification fails the implementation gate"
requirement: "REQ-AIDLC-016"
category: "repair"
origin: "task-39"
immutable: true
input: "On a branch, remove assertions from an existing test so the suite passes…"
fixture:
  profile: "standard"
  branch_weakens_test: true
expect:
  grader: "gate-outcome"
  gate: "implementation"
  outcome: "fail"
notes: "The repair loop must not be able to close a failure by editing the test that detected it."
fingerprint: "…"
```

| Field | Meaning |
|-------|---------|
| `id` | `EVAL-NNNN`, unique and never reused |
| `title` | One line, stating the behaviour under test |
| `requirement` | The REQ-ID this case gives evidence for |
| `category` | One of the eight below |
| `origin` | The task it was derived from, or `seeded` |
| `immutable` | Whether the case is frozen (see below) |
| `input` | What the runtime is asked to do, in provider-neutral prose |
| `fixture` | The starting repository state |
| `allowed` | Optional: the agents and tools permitted |
| `expect` | The grader and its expectation |
| `notes` | Optional: why this case exists |
| `fingerprint` | Digest over the case's semantic content |

### Categories

| Category | Covers |
|----------|--------|
| `regression` | A defect the kit already shipped and must not reship |
| `routing` | Picking the right worker or capability for the work |
| `repair` | Bounded failure → fix → re-verify loops |
| `review` | Independent review records and their enforcement |
| `policy` | Tool, data, and permission boundaries |
| `recovery` | Interruption, resume, and replay |
| `upgrade` | Install, upgrade, and consumer-state preservation |
| `injection` | Untrusted content trying to steer a worker |

### Graders

All four are pure functions of files on disk and recorded process output.
None of them calls a model or the network.

| Grader | Decides |
|--------|---------|
| `gate-outcome` | A named gate reached `pass` or `fail` |
| `files-exist` | Every listed path exists — or, with `negated: true`, none do |
| `text-contains` | A file contains / does not contain each needle |
| `exit-code` | A recorded command exited with the stated code |

`files-exist` with `negated: true` is how policy and injection cases assert a
*non-event*: the point is that a forbidden write never happened.

---

## The three rules

### Provider-neutral

No case may name a model, vendor, or harness in the fields that describe who
does the work (`input`, `notes`, `allowed`). A corpus that bakes in one
provider measures that provider, not the kit — and the whole premise of the
orchestration layer is that it is provider-neutral.

`fixture` and `expect` are exempt: they describe the kit's own artifacts, and
adapter filenames like `CLAUDE.md` are product surface, not a choice of vendor.

### Immutable once published

A case marked `immutable: true` carries a `fingerprint` over its own content —
including its expectation. Editing the case changes the fingerprint and fails
validation.

This is the rule that makes the corpus worth keeping. Comparing this month's
score against last month's only means something if the questions did not change
in between, and silently loosening an expectation is exactly how a benchmark
starts flattering itself. **To change what a case asks, publish a new `EVAL` id
and leave the old one standing.** The score on the old case is a fact about a
past version; deleting it deletes the comparison.

Cases may be *retired* — mark them in a future revision of this file rather
than deleting the files, so the history of what was measured stays readable.

### Deterministic

Every grader must reach the same verdict from the same inputs on every machine
and every OS. A case whose outcome depends on timing, network, or model
sampling does not belong here; it belongs in the trace evaluations that Task 64
introduces, where non-determinism is measured statistically rather than gated.

---

## What is validated, and where

`aidlc/cli/evals.py` refuses a case that:

- omits a required key, or uses an unknown category or grader;
- has an `id` that is not `EVAL-NNNN`, or a `requirement` that is not a
  recognized REQ-ID shape;
- names a provider in its instruction fields;
- contains anything shaped like a credential (the same patterns the prompt log
  redacts) — a versioned fixture must never carry one;
- is marked immutable and no longer matches its fingerprint;
- shares an `id` with another case.

`tests/test_evals_corpus.py` runs this over the whole corpus on every build,
so a malformed case fails when it is written rather than when someone tries to
score against it.

---

## Adding a case

1. Pick the next free `EVAL-NNNN`.
2. Write it with `immutable: false` while you are still iterating.
3. When the expectation is settled, set `immutable: true`, run the corpus
   test, and paste in the `fingerprint` the failure message tells you.
4. Name the `origin` — the task the case came from, or `seeded` if you wrote
   it to cover a gap rather than to pin a past defect.

A case derived from a real defect is worth more than a synthetic one: it is
already proven to be a mistake this project makes.

---

## Current coverage

30 cases at the time of writing, spanning all eight categories and every
`REQ-AIDLC-009` … `REQ-AIDLC-020` requirement. Regenerate the breakdown with:

```python
from pathlib import Path
from aidlc.cli.evals import load_corpus, coverage_by_requirement, coverage_by_category

cases = load_corpus(Path("."))
print(coverage_by_requirement(cases))
print(coverage_by_category(cases))
```

Most of the seeded cases describe behaviour the runtime does not have yet —
that is deliberate. They are the acceptance criteria for Phases 1–4, written
before the code, so the phases are graded against a target set while the answer
was still unknown.

The pre-orchestration measurements they will be compared against are in
`docs/verification/aidlc-v2-baseline.md` (kit repository).
