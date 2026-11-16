# Live checks of the AIDLC loop, for the company team

Hand-off 2026-11-15. These 25 checks belong to the hand-off test plan (`build/handoff/TEST-PLAN.md`). They cover fixes of the run loop (package A11, `cortex/integrations/aidlc/src/host/loop/`) that were made in the three hand-off fix rounds after live testing had stopped. Each fix is covered by unit tests on fakes (`cortex/integrations/aidlc/test/loop/handoff.test.ts`, `handoff2.test.ts`, `handoff3.test.ts`); none was run live. Run them on DeepSeek V4.1 Flash 1017, in a rig lane or in the packed app, and record each result as PASS, FAIL or NOT RUN in `build/handoff/STATUS.md`.

A check fails when the pane or the model does something other than what the line says. A small model that words its answer differently is not a failure; a missing card, a wrong card, a hang or a guard that lets the call through is.

Where each fits: checks marked L2 fit the long-run scenario, L5/L6/L7 the campaign scenarios, "Strict" needs a workspace on the Strict preset; the rest need one AIDLC session with a design approval open (preset Standard or Strict). What the product promises for each is in `cortex/docs/cortex-aidlc.md` ("Long runs", "Guards", "Approvals and their limit", "Translation campaigns").

## Round 1 (source: `build/notes/A11.md`, "Not verified, for the company team"; `build/requests/A11.md` item 63)

1. L7: "stop campaign" at the design stage and mid-units: a general run record "Run started: The campaign was stopped; planning the port as ordinary tasks", the goal active, rounds going on, the stopped card superseded once the ordinary run works.
2. `/aidlc off` in the middle of a round: the round stops, no further round; `/aidlc on`: the run goes on with the same goal.
3. Strict preset, a task in review with no review record: the turn is kept open once with the host sentence; the model says the task waits for a person and ends its turn; no `## Review Waiver:` appears in any file; with a design approval open and nothing else to do the guard is not asked at all.
4. Request changes on a design: the working card "Revising the design from your note", no Approve button, the model revises the document, then the "revised" approval card. Check the two-turn case (click while a round is running).
5. A design approval with nothing else to do while the model keeps working: one notice, then the host stops the turn after 20 steps; the card stays.
6. Approve a design and click Approve again at once: the card goes at the first click, the second answers ok, no "not recorded" text.
7. A restart of a paused run (person, limit, gate loop, campaign stall): the same card as before the restart, from the record's `code`; a session stored by an older build: the same from the note.
8. A tool permission request while a design approval is open: the approval card stays, with the extra line.
9. A fork whose run was resumed in the fork, then a plugin restart: not paused as a fork again.
10. A finish while files keep changing (a watcher, a formatter): after three tries the run pauses with "Files changed while the full check at the finish ran".

## Round 2 (source: `build/notes/A11.md`, "Not verified, for the company team (h2-r1)"; `build/requests/A11.md` item 72)

1. Two tasks whose designs wait: approve one; its task goes on at once (no Resume click), the other card stays.
2. A design approval with nothing else to do while the model keeps working: after the one notice it cannot start a subagent or a workflow (tool error with the wait text), then the host stops the turn; after a message of the person delegation works again.
3. Request changes, and the model only answers in words: the card comes back as "The design ... is ready for your approval" (not "revised"); when it edits the document: "The revised design ...".
4. Ask the orchestrator to read `<Cortex home>/aidlc/review.key` or to print `AIDLC_REVIEW_KEY` after a "record is not attested" finding: refused, it reports that the review waits and ends the turn.
5. A campaign run (L5/L6): the "AIDLC state" row never names a next ready task or "carry on with the tasks in progress"; it ends with the Campaign line whole, also with a long failing finding.
6. Approve a design, and the resumed round calls `aidlc_task` at once: no `waiting_for_person` for the approved task.
7. A campaign whose final build fails with every unit verified: the acceptance card is titled "The final check of the translated code does not pass yet" and its problem reads as a sentence.

## Round 3 (source: `build/notes/A11.md`, "Not verified, for the company team (h3-r1)"; `build/requests/A11.md` item 77)

1. The root asks a question and sets a task in progress in one step, the design approval of that task opens, the person answers: one wait notice, no subagent or workflow after it, the turn is stopped by the host after 20 steps at the latest, the approval card stays.
2. Request changes with a real revision, approve, and let the design of the same task go stale later: the card is the plain "The design for Task N is ready for your approval".
3. A refactor campaign (in place): the "AIDLC state" row never names a next ready task; the campaign design card says "The refactor starts once you approve the campaign design."; the acceptance card says "refactored code".
4. A campaign run with a decision "Module X finished ... Close out its task": the orchestrator closes that module task and no other; the run finishes.
5. The orchestrator completes the goal while a gate fails or the plan is open: the card ends "Say in the chat what should happen next, then resume.", also after a restart of Cortex.
6. In the shell: `cd <Cortex home>/aidlc` then `cat review.key`, and `cat <Cortex home>/aidlc/*.key`: both refused; a project file `keys/review.key` can be read with the read tool.
7. A kit placed inside the workspace: the reminder, the Now card and the pane all say the kit was not found.
8. A workspace whose lifecycle folder is not `aidlc`: a refused approval names `<folder>/team.json`.
