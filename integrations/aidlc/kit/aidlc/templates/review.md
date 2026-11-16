<!--
Review record template (AIDLC review loop — ADR-001, REQ-AIDLC).

One record per (task, gate) at the configured reviews dir, named
`review-<task-id>-<gate>.md`. The CLI (`aidlc review run` / `aidlc
review init --human` + `finalize`) fills and SEALS this file — do not
hand-edit the seal. The reviewer runs read-only and never writes the
record (REQ-AIDLC-005).

Required headings: Verdict / Task / Gate / Scope Reviewed / Findings /
Checks Performed / Reviewer.
-->

## Verdict:
<!-- APPROVE | REQUEST_CHANGES | BLOCK -->
APPROVE

## Task:
aidlc/tasks/task-NN-<slug>.md

## Gate:
<!-- design | implementation | validation | integration -->
implementation

## Scope Reviewed
- Diff range: <merge-base>..<head>
- Files: <paths reviewed>

## Findings
<!-- One bullet per finding, or "None." -->
- None.

## Checks Performed
<!-- The gate predicate checklist the reviewer evaluated. -->
- ...

## Reviewer
- mode: <headless | subagent | human>
- harness: <claude-code | codex | human>
- model: <model id, or "human">
- session_id: <harness-reported session id, or reviewer email for humans>

<!-- aidlc-seal
head_sha: <filled by the CLI>
diff_sha256: <filled by the CLI>
body_sha256: <filled by the CLI>
sealed_at: <filled by the CLI>
session_id: <filled by the CLI>
model: <filled by the CLI>
-->
