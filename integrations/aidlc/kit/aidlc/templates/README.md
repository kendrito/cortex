# AIDLC Artifact Templates

Templates for every artifact the AIDLC references. Drop these into the matching directories of the host project, fill them in, and they pass the gate checks defined in [`../standards.md`](../standards.md).

| Template | Drop into | Phase | Gate it satisfies |
|----------|-----------|-------|-------------------|
| [`plan.md`](plan.md) | `aidlc/plans/plan-<name>.md` | 3. Planning | G-PLN |
| [`task.md`](task.md) | `aidlc/tasks/task-NN-<slug>.md` (Standard / Architectural scope) | 3. Planning | G-PLN |
| [`task-trivial.md`](task-trivial.md) | `aidlc/tasks/task-NN-<slug>.md` (Trivial scope: nine sections, one file) | 3. Planning | G-PLN |
| [`requirement.md`](requirement.md) | `docs/requirements/<REQ-DOC>.md` (per REQ entry) | 1. Intake | G-REQ |
| [`hld.md`](hld.md) | `docs/design/hld/DES-<CSCI>-HLD.md` | 2. Design | G-DES |
| [`lld.md`](lld.md) | `docs/design/lld/DES-<CSCI>-LLD-<TOPIC>.md` | 2. Design | G-DES |
| [`adr.md`](adr.md) | `docs/architecture/ADR-NNN-<slug>.md` | 2. Design | G-DES (architectural scope) |
| [`runbook.md`](runbook.md) | `docs/operations/<topic>.md` | 7. Deploy Readiness | G-DEP |
| [`agent-manifest.yml`](agent-manifest.yml) | path of agent's `output_manifest` | 4. Implementation | agent-manifest CI job |
| [`hotfix.md`](hotfix.md) | `aidlc/tasks/task-NN-<slug>.md` (`## Type` Hotfix) | (special) | bypasses G-DES via waiver |
| [`waivers.md`](waivers.md) | (paste blocks into a task file) | any | declarative escape hatch |
| [`rtm-waivers.md`](rtm-waivers.md) | `docs/verification/RTM-waivers.md` | 5. Validation | G-VAL |

---

## How to use

For most templates: copy the file to its target path, rename it, and fill in the placeholders. Do not delete sections you don't need — leave them with `N/A` and a one-line justification; the schema check fails a task file that lacks a section its scope requires, or leaves out a value the verifier reads (an enum such as Type or Status, a REQ-ID, a design reference or waiver, a verification command, an acceptance checkbox).

For a task, pick the template by scope (`../standards.md` §3.2). `task.md` carries every section a Standard or Architectural task needs. `task-trivial.md` carries the nine a Trivial task needs — a one-file change with no contract change. A Trivial task declares exactly one file under Files to Modify and none to create, and its commits may change only that file (TSK-3.7). A change that needs a second file is Standard: use `task.md`.

For `agent-manifest.yml`: the agent itself produces this at the path passed to it via the task contract (see `../README.md` §6.2). The template here documents the required shape so you can hand-write one in degenerate cases.

For `waivers.md`: this is a reference card, not a destination file. Copy the relevant block into the task file's matching section.

---

## Adapting to your project

The templates assume the AIDLC's default conventions:

- Requirements organised under `docs/requirements/CSCI-NN-<NAME>.md` with per-REQ entries
- A traceability matrix at `docs/verification/RTM.md`
- Operations docs at `docs/operations/`
- Architecture decisions at `docs/architecture/ADR-NNN-<slug>.md`

If your project uses different paths or different requirement IDs (Jira tickets, RFCs, raw GitHub issues), search for these strings in the templates and replace with your equivalent. The shape of each artifact stays the same — only the path conventions change.
