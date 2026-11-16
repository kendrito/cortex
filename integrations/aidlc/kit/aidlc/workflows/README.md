# Workflows

**Project-owned.** `aidlc upgrade` never rewrites anything here.

One workflow per file. A workflow is a dependency graph of nodes, each naming
a **capability** rather than a specific agent, so routing stays a run-time
decision and a registry change does not require editing every workflow.

Schema and field rules:
Runtime LLD §2 (kit repository: `docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md`).
Worked examples: [`aidlc/schemas/valid/`](../schemas/README.md).

## Edges are derived, never declared

A node's `inputs` name artifacts; the edges follow. There is no separate edge
list to disagree with them. A node is ready when every artifact it consumes
exists — that is the only readiness rule.

## What fails closed

A cycle, an input nothing produces, two nodes producing one artifact, a
duplicate node id, a node with no outputs, and an absent `write_scope` are all
validation errors. Write `write_scope: []` for a read-only node: absent must
never mean unbounded, because bounded scopes are the isolation the scheduler
depends on.

## What a node needs, and gates

`capability` names the kind of work; the optional `requires_tools` (from the
agent tool vocabulary: `read`, `write`, `run-tests`, `run-build`,
`run-shell`, `network`, `search`, `review`, `approve`) names what the work
cannot be done without. The router rejects any agent lacking one, so a
node that must run the tests is never staffed by an agent with no shell.
`aidlc run explain <workflow>` shows every choice and every rejection.

A human decision is a node of its own kind — no agent runs it:

```yaml
  - id: "approve-contract"
    kind: "gate"
    approval: "human"
    inputs: ["contract"]
    outputs: ["contract-approval"]   # exactly one: the approval artifact
```

The run pauses when it reaches the gate; `aidlc run approve <run>
approve-contract` completes it, and `aidlc run resume <run>` continues.

A node can also ask a human a question (Task 113). The node before it writes
`{"question": "...", "options": ["...", "..."]}` as its output; the pause
reads it, the run stops, and the answer is the pause's output:

```yaml
  - id: "choose-store"
    kind: "pause"
    inputs: ["store-question"]     # exactly one: {question, options[]}
    outputs: ["store-choice"]      # exactly one: the answer
```

`aidlc run answer <run> choose-store --choice <option>` records the answer
(the first one stands), and `aidlc run resume <run>` continues. Neither a
gate nor a pause takes an agent, a capability, tools, budgets, or a write
scope.

## A run that writes starts on an approved task

The human gate for a run is its task's design approval, not a node in the
graph (ADR-008 decision 5). Where the profile's design precondition is on,
`run start` of a workflow with any writer node needs `--task NN` and refuses
unless a human approved that task's design — the same check `aidlc check`
applies at G-PLN — naming the command that approves it. `--allow-ungated`
starts the run anyway and records that it did (`run status` shows it). A
read-only workflow and a `--dry-run` need no task. Gate nodes stay
available for a team that wants a stop inside a run; the shipped presets
have none beyond `independent-qa`'s.

## Being told

`[orchestration].notify_command` in `aidlc/aidlc.config.toml` is an argv
list, never a shell string. It runs with one JSON payload on stdin —
`run_id`, `event`, `node`, the approval or question, and `next_command` —
whenever a run asks for an approval, asks a question, or ends. It has ten
seconds; a failure is recorded as `notify.failed` and never changes the
run.

## Running one

```bash
python aidlc/cli run start <workflow-id> --dry-run   # deterministic fake executor
python aidlc/cli run start <workflow-id> --task NN   # headless Claude (Task 77)
python aidlc/cli run status <run-id>
python aidlc/cli run events <run-id>
```

Without `--dry-run` the `[orchestration] executor` runs each node. Spending
model tokens is an explicit opt-in: set it to `claude-headless` (headless
Claude, under the AIDLC policy hook). With the default `auto`, or when no
`claude` binary resolves, the command refuses: refusing beats silently
running a fake and reporting success.
