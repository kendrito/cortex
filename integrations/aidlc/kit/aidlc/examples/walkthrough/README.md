# Walkthrough: from `init` to an audited task (runnable)

One task, the whole lifecycle, on the **standard** profile: install the kit,
plan a change, watch a gate fail and pass, stop at the design until a human
approves it, pick the work up again after `/clear`, implement it, validate it
from real test results, review it, merge it, and close it out so the audit
gate passes.

Every command on this page runs in CI. `tests/test_walkthrough.py` in the kit
runs them in this order, on Windows and Linux, asserts each gate's outcome,
and fails if the list of `aidlc/cli` commands here and the list it ran ever
differ.

**Who does what.** Each step is marked **Human** or **Agent**: who does it
when an AI coding agent works the task with you. Here you play both. The
one step an agent may never do for you is the design approval in step 3.

**Shells.** Blocks marked `shell` run unchanged in bash, zsh, and
PowerShell. Where the shells differ, a `bash` block is followed by its
`powershell` twin.

**You need** Python 3.11 or later, git 2.28 or later, pytest
(`python -m pip install pytest`), and a clone of the kit. Steps 3 and 6
mention Claude Code; nothing on this page needs it.

## 0. A scratch repository — Human

Point `KIT` at your clone of the kit, with forward slashes, and make an empty
directory:

```bash
KIT=/path/to/aidlc-kit
mkdir demo && cd demo
```

```powershell
$KIT = "C:/path/to/aidlc-kit"
mkdir demo; cd demo
```

Make it a git repository with an identity. The approval in step 3 is taken
from `user.email`, so use your own if you like:

```shell
git init -q -b main
git config user.email you@example.com
git config user.name "You"
```

## 1. Install the kit — Human

Run the kit's CLI from the clone. This is the drop-in form: nothing is
installed into Python.

```shell
python $KIT/aidlc/cli init --target . --mode governance --profile standard --name demo --type greenfield --agent claude-code --non-interactive
```

`init` copies the lifecycle into `aidlc/`, writes `aidlc/aidlc.config.toml`
with `profile = "standard"` (planning, implementation, integration, and
audit are **hard** gates), and installs the Claude Code adapter: `CLAUDE.md`
and `.claude/settings.json`, whose hooks keep the prompt log, guard human
approvals, and put `resume` in the agent's context at session start. Two
things in it matter below:

- `aidlc/team.json` names your git identity `tech-lead`: you may approve a
  design.
- `[audit].since` in the config is today. The audit gate's completion rules
  judge every task completed from this date on.

Keep test output out of git, and commit the install. `Initial commit` is
one of the subjects that needs no task prefix.

```bash
printf 'build/\n__pycache__/\n.pytest_cache/\n' >> .gitignore
```

```powershell
Add-Content .gitignore "build/", "__pycache__/", ".pytest_cache/"
```

```shell
git add -A
git commit -q -m "Initial commit"
```

## 2. Plan the work — Agent

Three files and a tracker line. An agent writes these from your request;
here you do.

A requirement. Save it as `docs/requirements/REQS.md`:

```markdown file=docs/requirements/REQS.md
# Requirements

### REQ-001: Greeting
**Status:** Approved

The service SHALL return a greeting that names the caller.
```

A design, still **Draft**. Save it as `docs/design/lld/DES-DEMO-LLD.md`:

```markdown file=docs/design/lld/DES-DEMO-LLD.md
# Demo LLD

**Status:** Draft

## 1. Greeting

`greet(name)` returns `Hello, <name>!`.
```

A Standard task that cites both. It is `aidlc/templates/task.md` with every
section filled in. Save it as `task-1-greeting.md` in `aidlc/tasks/`:

````markdown file=aidlc/tasks/task-1-greeting.md
# Task 1: Greet the caller

## Type
Feature

## Status:
pending

## User Story
As a caller, I want a greeting that names me, so that I know the service heard me.

## Priority:
Medium

## Complexity:
Low

## Phase:
standalone

## Scope Classification
Standard

## Requirements
- REQ-001

## Design References
- docs/design/lld/DES-DEMO-LLD.md#1-greeting

## Current State
- The project has the kit and nothing else.

## Implementation Plan

### Sub-Task 1.1 — The greeting

**File(s):** `src/greeting.py`, `tests/test_greeting.py`

`greet(name)` returns `Hello, <name>!`, as the LLD's section 1 says.

**Acceptance criteria:**
- [ ] `greet("Ada")` returns `Hello, Ada!`

## Files to Create
| File | Purpose |
|------|---------|
| `docs/requirements/REQS.md` | REQ-001 |
| `docs/design/lld/DES-DEMO-LLD.md` | the greeting's design |
| `src/greeting.py` | `greet()` |
| `tests/test_greeting.py` | TEST-UNIT-0001 |
| `docs/verification/RTM.md` | the traceability matrix |

## Files to Modify
None

## Dependencies
- None

## Testing

### Unit Tests
- [ ] TEST-UNIT-0001 (`Verifies: REQ-001`): `greet()` names the caller

### Verification Commands
```bash
python -m pytest --junitxml=build/junit.xml
python aidlc/cli check
```

## Risks
- None foreseen

## Acceptance Criteria
- [ ] TEST-UNIT-0001 passes
- [ ] `python aidlc/cli check` passes
````

Every file the task's commits will change is declared under `## Files to
Create`: the audit gate checks that, once the task is complete.

Put the task on the tracker. Under `## Standalone Tasks` in
`aidlc/task-tracker.md`, add:

```markdown
- [ ] Task 1: Greet the caller (`tasks/task-1-greeting.md`)
```

**Watch a gate fail.** Delete the task's `## Acceptance Criteria` section,
from its heading to the end of the file, and run the planning gate:

```bash
python aidlc/cli check --gate planning
echo "exit code: $?"
```

```powershell
python aidlc/cli check --gate planning
"exit code: $LASTEXITCODE"
```

```text
G-PLN (planning) [hard]: FAIL (1 errors, 0 warnings, 0 infos)
  ERROR   missing required section(s): ## Acceptance Criteria  [aidlc/tasks/task-1-greeting.md]
aidlc check: FAILED
exit code: 1
```

On standard the planning gate is **hard**: CI, and the git hook in step 8,
stop here. Put the section back and it passes:

```shell
python aidlc/cli check --gate planning
```

```text
G-PLN (planning) [hard]: PASS (0 errors, 0 warnings, 0 infos)
aidlc check: passed
```

## 3. Start the task, then approve its design — Agent, then Human

**Agent.** Work happens on a task branch. A feature branch is
`f/task-NN-<slug>`; bug fixes, hotfixes, refactors, and docs-only work use
`b/`, `h/`, `r/`, and `d/` ([standards §9.1](../../standards.md#91-branch-naming)).
Every commit's subject starts `Task 1:`.

```shell
git checkout -b f/task-1-greeting
git add -A
git commit -q -m "Task 1: plan the greeting"
```

Start the task: the value under `## Status:` becomes `in_progress`, with
today's date in place of `YYYY-MM-DD`, on the line below the heading:

```markdown
## Status:
in_progress (YYYY-MM-DD)
```

```shell
python aidlc/cli check --gate planning
```

```text
G-PLN (planning) [hard]: FAIL (1 errors, 0 warnings, 0 infos)
  ERROR   task 1 is in_progress but its design is not approved (no sealed human design record; and
          not every cited design is approved: docs/design/lld/DES-DEMO-LLD.md (needs Status: Approved))
          — a human approves it with: ! python aidlc/cli review init --human --task 1 --gate design, ...
aidlc check: FAILED
```

The planning gate will not let work start on a design no human approved.
The finding prints the long form, a draft-then-seal pair; the one-command
form is below.

**Pick it up after `/clear`.** Say the session ends here, or you clear it
(`/clear` in Claude Code). Claude Code's `SessionStart` hook puts
`python aidlc/cli resume --brief` back in the agent's context. In any other
harness the agent runs it first, and you can too:

```shell
python aidlc/cli resume
```

```text
AIDLC resume - profile: standard

In-flight tasks (1):
  Task 1  in_progress (YYYY-MM-DD)  Greet the caller
    blocked at planning: task 1 is in_progress but its design is not approved (...)
...
Uncommitted lifecycle files (1):
   M aidlc/tasks/task-1-greeting.md

Next:
  Agent (a run that waits on a human resumes after the human's step):
    (no run to resume)
  Human - run with ! or in your own terminal:
    python aidlc/cli review approve --task 1 --gate design
```

**Human.** The command under the Human heading is yours. An agent following
this page stops here and asks you to run it: the guard in
`.claude/settings.json` denies an agent every command that creates or seals
a human approval. In Claude Code, type it after a `!`; anywhere else, in
your own terminal:

```shell
python aidlc/cli review approve --task 1 --gate design
```

It takes the approver from `git config user.email`, never from a flag,
checks that you are a tech-lead in `aidlc/team.json`, and writes and seals
`review-1-design.md` in `aidlc/reviews/`. The record is sealed against the
design, the task's plan and the LLD section it cites, so code commits do
not stale it; editing the design does.

**Agent.** The gate passes, and the task's first work commit takes the
record with it:

```shell
python aidlc/cli check --gate planning
git add -A
git commit -q -m "Task 1: start work"
```

## 4. Implement — Agent

The code, and a test that carries an ID and names the requirement it
verifies. Save them as `src/greeting.py` and `tests/test_greeting.py`:

```python file=src/greeting.py
def greet(name: str) -> str:
    """REQ-001: a greeting that names the caller."""
    return f"Hello, {name}!"
```

```python file=tests/test_greeting.py
"""TEST-UNIT-0001: greet() names the caller.

Verifies: REQ-001
"""

from src.greeting import greet


def test_greet_names_the_caller():
    assert greet("Ada") == "Hello, Ada!"
```

```shell
git add -A
git commit -q -m "Task 1: greet the caller"
python aidlc/cli check --gate implementation
```

```text
G-IMP (implementation) [hard]: PASS (0 errors, 0 warnings, 0 infos)
```

## 5. Validate from test results — Agent

A `Verifies:` tag is a claim. The validation gate counts a requirement
covered only when its tagged test ran and passed. Before the suite has run,
there is nothing to read:

```shell
python aidlc/cli check --gate validation
```

```text
G-VAL (validation) [soft]: WARN (0 errors, 1 warnings, 1 infos)
  WARNING coverage is static: no test results at build/junit.xml, ...
```

On standard that is a warning; on full it is an error. Run the suite with a
JUnit report at `build/junit.xml`, the default `[paths].test_results`, and
check again:

```shell
python -m pytest --junitxml=build/junit.xml
python aidlc/cli check --gate validation
```

```text
G-VAL (validation) [soft]: PASS (0 errors, 0 warnings, 2 infos)
  INFO    matrix: 1 REQs, 1 test files, 1 REQs covered by tests, 0 waived orphans
  INFO    1 REQs covered by passing tests (results: build/junit.xml)
```

`--results` names the report when it is somewhere else. The audit gate
wants the traceability matrix on standard, so write it from the same run:

```shell
python aidlc/cli check --gate validation --results build/junit.xml --write-rtm docs/verification/RTM.md
```

## 6. Review — Agent

Move the task to review: the value under `## Status:` becomes `review`.
Commit it with the matrix, then ask for an AI review of the implementation:

```shell
git add -A
git commit -q -m "Task 1: move to review"
python aidlc/cli review run --task 1 --gate implementation
python aidlc/cli review status --task 1
git add -A
git commit -q -m "Task 1: record the implementation review"
```

`review run` spends tokens: it runs the reviewer `[review] runner` names,
the `claude` CLI by default, and the CLI seals what it answers. On standard
a review is optional, so without a reviewer leave out those two commands
and the commit after them. On full, every reviewable gate needs a sealed
record before the task completes, and the audit gate checks them.

## 7. Merge and close out — Human merges, Agent closes out

**Human.** Merge the branch. A fast-forward keeps the task's own last
commit at the tip:

```shell
git checkout main
git merge --ff-only f/task-1-greeting
git rev-parse --short HEAD
```

**Agent.** Close the task, in one commit:

1. The value under `## Status:` becomes `complete (commit <sha>, YYYY-MM-DD)`,
   with the commit `git rev-parse` printed. It is a commit whose subject
   starts `Task 1:`; the integration gate checks that.
2. Tick every checkbox in the task file. A task in `aidlc/tasks/done/` with an
   unticked acceptance criterion fails the planning gate.
3. Move it to `aidlc/tasks/done/`, and tick its line in the tracker.
4. Add the prompt log's history rows for the sessions that worked on it.

```shell
git mv aidlc/tasks/task-1-greeting.md aidlc/tasks/done/
python aidlc/cli log rollup
git add -A
git commit -q -m "Task 1: close out"
python aidlc/cli check
```

```text
G-REQ (intake) [hard]: PASS ...
G-DES (design) [soft]: PASS ...
G-PLN (planning) [hard]: PASS ...
G-IMP (implementation) [hard]: PASS ...
G-VAL (validation) [soft]: PASS ...
G-MRG (integration) [hard]: PASS ...
G-DEP (deployment) [soft]: PASS ...
G-AUD (audit) [hard]: PASS (0 errors, 0 warnings, 0 infos)
aidlc check: passed
```

The audit gate has checked that the task is in `done/` and ticked, that
every file its commits changed is declared, and that every declared file
exists.

## 8. Resume, and keep the gates on — Agent, then Human

**Agent.** The next session starts where every session does:

```shell
python aidlc/cli resume
python aidlc/cli status
```

`resume` shows nothing in flight and nothing waiting on a human; `status`
counts the archived task.

**Human.** Make git run the gates for you: the planning gate on every
commit, and every gate, judged from `build/junit.xml`, on every push.

```shell
python aidlc/cli hooks install
```

## Where to go next

- [`process-flow.md`](../../process-flow.md): the same lifecycle, phase by
  phase, with what the human and the agent each do.
- [`core/operating-card.md`](../../core/operating-card.md): the one page an
  agent loads every session.
- [`profiles.md`](../../profiles.md): what `minimal` and `full` change.
- [`adapters/README.md`](../../adapters/README.md): what each adapter
  installs for an interactive session, and the manual equivalent where it
  installs nothing.
