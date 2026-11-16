# AIDLC live pane: final design ("Living map")

Status: final design for implementation. Winner of the three proposals: **B, living map** (`b-living-map`), with grafts from A (`a-instrument`) and C (`c-editorial`). This document is complete on its own; the mockups are illustrations only. The merged mockup will live at `design/final/mockup.html`.

Contents: 0 verdict, 1 principles, 2 tokens and type, 3 layouts, 4 shared vocabulary, 5 components and states, 6 agent map algorithm, 7 timeline view, 8 translation campaign view, 9 whole-pane states, 10 motion, 11 real-time rules, 12 data contract, 13 accessibility, 14 implementation notes, 15 what to avoid, 16 dependencies and risks.

---

## 0. Verdict

Judged from fresh headless renders of all three mockups (docked light and dark, full screen light and dark, translation docked and full, finished, approval, task detail, two moments of the live loop each; the `judge-*.png` files were deleted after review round 1 to save disk) plus a scripted probe of B's live loop.

Review round 1 of the merged mockup corrected this document in sections 3.2, 4.2, 4.4, 5.2, 5.4, 5.5, 5.6, 5.7, 5.10, 6.1, 6.2, 9.3, 9.9, 10, 11, 13, 14, 15 and 16. Each correction is marked "(r1)".

Review round 2 (per-frame probes on both layouts, about 300 renders) corrected sections 2, 3.2, 4.3, 5.2, 5.4, 5.8, 5.9, 5.10, 6.1, 8.3, 8.4, 9, 9.6, 10, 11 and 15. Each correction is marked "(r2)". The round-2 verdict and the open fixes are in `final/REVIEW-R2.md`.

| Criterion (10 each) | A instrument | B living map | C editorial |
|---|---|---|---|
| Beauty and point of view | 8 | 9 | 8 |
| Calm | 9 | 8 | 6 |
| Completeness of required information | 8 | 9 | 9 |
| Clarity of per-task gates | 8 | 8 | 9 |
| Live agent diagram and its stability | 6 | 8 | 7 |
| Full screen and mini chat | 8 | 9 | 7 |
| Real-time feel | 7 | 9 | 7 |
| Feasibility and bug risk | 8 | 7 | 6 |
| Accessibility | 8 | 9 | 8 |
| **Total (90)** | **70** | **76** | **67** |

Why B wins: it is the only proposal where the agent team is a real diagram of the work (orchestrator, tasks with their gates as rings, agents hanging off the task they serve), and its docked form (the lane tree) shows task, gates and agents in one glance instead of three separate sections. Full screen is the most striking of the three and still reads top to bottom.

What B gets wrong, and what replaces it:

| B weakness (seen in renders or probe) | Fix in this design | Source |
|---|---|---|
| No permanent answer to "what is happening, what do you need from me"; the approval card floats over the map and shifts layout when it appears | A permanent **Now card** in one fixed place; it changes kind in place | A |
| Gates on a lane are eight unlabeled pills until a separate layer replaces the whole pane | **Inline task detail**: labelled gate strip, gate list, pending gates folded into one line, retry history | A and C |
| In a translation campaign agents were re-packed whenever team membership changed (probe: 40 node moves in 13 s at 4x) | **Seat for life**: nobody moves because someone else arrived or left | A (seats), C (lanes never re-sort) |
| Flat unit wafer; no per-unit evidence | Wafer in **module rows** with percent, segmented state bar, evidence panel per unit, parked list with bridge | A |
| No history: once an agent folds, its story is gone | **Timeline** view (swim lanes) as the second view of the map area | C |
| Plan is only a task list | Milestones with due dates and a "Why this order" disclosure in the plan column | C |
| Mixed words ("Build" and "Implementation" for the same thing) | Kit phase names everywhere; one status word per task | C |
| Two-sided map above 980 px reads in a circle and clips labels at the right edge | **One-sided fan only** | judge |
| Phase labels not centred under their pips; agent activity clipped without ellipsis; "+2 mor..." cut; station count hard-coded | Listed in section 15 as defects to remove | judge |

---

## 1. Principles

1. **One hero.** The map (full screen) or its unrolled form, the lane tree (docked). Everything else is quiet text.
2. **One card.** The Now card is the only card with a tinted surface that asks for attention. There is never a second attention card, banner stack, or toast for system events.
3. **Colour means state, nothing else.** Blue = working or checking. Green = passed or proven. Amber = needs a person, or a soft warning. Red = failed. Everything else is ink on the surface.
4. **Motion means change.** Nothing moves on a timer except one thin rotating arc on nodes that are working and the slow pulse of a gate being checked.
5. **Position is identity.** A task keeps its place for the whole run. An agent keeps its seat for its whole life. Nothing moves because something else arrived or left.
6. **Honest data.** Kit results carry "as of" times. Stale results look stale. Unknown is drawn as unknown, never as passed.
7. **Approvals are the person's.** Approve buttons run only from a real click. The pane says so in plain words.
8. Sentence case, active voice, no exclamation marks, no emoji, English only, no vendor or model-maker branding in any text.

---

## 2. Tokens and type

All colours come from the app theme; the pane CSS has no theme selectors. Mockup tokens map as follows (values are the mockup's, for reference).

| Token | Light | Dark | Meaning | Cortex mapping |
|---|---|---|---|---|
| `surface` | #FFFFFF | #141A22 | pane | `--dsw-alias-bg-base` level |
| `surface-2`, `surface-3` | #F5F7FA, #ECF0F5 | #19202A, #202834 | recessed groups, hover | `--dsw-alias-bg-*` secondary levels |
| `ink`, `ink-2`, `ink-3` | #17202B, #4A5767, #768292 | #E6EBF2, #A8B3C1, #7C8898 | primary, secondary, tertiary text | `--dsw-alias-text-primary/secondary/tertiary` |
| `line`, `line-2` | ink 11% / 20% | white 9% / 18% | 0.5 px hairlines, inactive marks | `--dsw-alias-border-*` |
| `run`, `run-soft`, `run-line` | #3F5BEA, 10%, 34% | #7D93FF, 13%, 42% | working, checking, selection, focus | accent alias (`--dsw-static-deepseek-*` family) |
| `ok`, `ok-soft` | #1E8A62, 11% | #4CC496, 13% | passed, proven, complete | success alias; if missing, define once as a pane-local property derived from the static green palette |
| `wait`, `wait-fill`, `wait-soft` | #A9680A, #D79A2B, 14% | #E9AE4B, #E3A33B, 14% | needs a person, soft warning, parked | warning alias; same fallback rule |
| `bad`, `bad-soft` | #C5344E, 10% | #F06B82, 13% | failed | danger alias (`--dsw-static-red-*`) |
| `idle`, `idle-soft`, `idle-mark` | #B5BDC8, ink 6%, ink 13% | #4A5564, white 6%, white 13% | pending marks; (r2) `idle-mark` is the stroke of a pending ring segment, because a 3 px arc at 6 % is invisible | tertiary border / fill alias |

Type: the app's own UI stack (`--cortex-font-*`; Segoe UI Variable on Windows, SF Pro on macOS). No bundled or serif face. `font-feature-settings: "tnum"` on every number that changes. Code face only for real code: unit names, file paths, commands.

| Role | Size / line | Weight |
|---|---|---|
| Pane title | 16/22 docked, 18/24 full | 600 |
| Now card title | 14.5/20 docked, 16/22 full | 600 |
| Row title, agent role | 13/18 | 600 |
| Body, activity | 12.5/18 | 400 |
| Meta, status word, labels | 11.5/15 | 400 (status word 500) |
| Gate ids, clock | 10.5/12 | 400 |
| Stat figures (full header) | 18/22 | 600 |

Radii follow `docs/ui-radius.md`: Now card and grouped blocks R16, mini chat composer R20, controls R12, chips and tabs R8. Elevated surfaces use an elevation shadow and no border. Separators are 0.5 px. Every full-round shape carries `corner-shape: round`. Focus ring: 2 px `run`, offset 2 px, on every interactive element.

---

## 3. Layouts

The pane is a right-Sidebar tab. The host dock strip (about 44 px: tab chips, full-screen toggle, collapse) stays above the pane in both modes; the design never draws over it.

### 3.1 Docked (300 px to 70 % of the window; designed at 420 px)

One scrolling column, 16 px side padding, in this order:

```
[dock strip: "AIDLC 2/6" chip ............. expand, collapse]   host chrome
Title
repo, profile, 2 of 6 tasks complete
o---o---<>---o---(o)---o---o---o---o      plan track, current label only
[detection strip]                         translation only, until design approved
+------------------------------------+
| Now card (always present)          |
+------------------------------------+
[campaign block]                          translation only
(O) Orchestrator / activity               lane tree starts
 |- (ring) 41 Title            [chevron]
 |     -------- rail  status word
 |     [inline task detail when expanded]
 |     :- (o) Python developer     1m 08s
 |           Editing export/schema_v2.py
 |- (ring) 42 ...
Up next (3) / next milestone
   (ring) 44 Title                after 42
Complete (1)
   (ring) 40 Title                a1b2c3d
+------------------------------------+
| 9 requirements    6 passing tests  |    facts footer (end of the scroll)
| Last gate check   14:13, passed    |
| Kit               0.2.0, orchestrated
| Activity          31 events        |
+------------------------------------+
====================================== pinned, outside the scroll
 9 requirements, 6 passing . Checked 14:13 . Activity     facts bar (5.7)
```

Container queries on the pane width (r1): under 400 px rail pills shrink from 14 to 10 px wide, so that the status word beside the rail always fits; under 360 px the elapsed time on agent rows is also hidden; from 480 px lane titles may wrap to two lines.

Layers (docked only): Requirements, Agent, Activity and Unit open as a layer that slides over the pane body with a Back button. **Task detail is not a layer**; it expands inline in its lane (accordion: one lane open at a time).

### 3.2 Full screen (`useTabInfo().sidebar.fullscreen`)

```
+--------------------------------------------------------------------------------+
| Title                  o---o---<>---o---(o)---o---o---o---o     2/6    3   37.1k |
| repo, profile          Intake Design Approval Planning ...     tasks agents tok |
+----------------+---------------------------------------------+-----------------+
| Plan           | [Map | Timeline]                            | Now card        |
|  milestone     |                                             | (always)        |
|   41 title     |        (41)-- title ---------(o) agent      +-----------------+
|   rail status  |       /                                     | Inspector       |
|   42 ...       |  (O)----(42)-- title --------(o) agent      | selection       |
| Requirements   |       \                      (o) agent      | detail, or      |
|  REQ-001 ...   |        (43)-- title ---------(o) agent      | in flight +     |
| Health         |                                             | recent          |
|                |  legend                                     +-----------------+
|                |                                             | Mini chat       |
+----------------+---------------------------------------------+-----------------+
```

- Header band: grid `minmax(200px,360px) 1fr auto`, padding 18/24/16, hairline below.
- Main: grid `288px 1fr 368px`. Each column scrolls on its own; the map does not scroll (it lays out to its box) unless stations exceed the minimum spacing (section 6.2).
- Right column, top to bottom: Now card (height by content), Inspector (flex 1, scrolls, never under 160 px), Mini chat (`clamp(200px, 32%, 300px)`, collapsible to a 46 px bar). (r1) The chat is the small one of the three: when the Now card is tall (approval, done) the chat gives up height first, down to 200 px, before the inspector goes under 160 px.
- (r2) How the column yields, in order: (1) the chat shrinks to 200 px; (2) the inspector shrinks to the height of its own content when that is under 160 px (two "Recent" rows do not reserve 160 px), and otherwise down to 96 px; (3) only if the Now card plus 96 plus 200 still does not fit does the chat fall to its 46 px bar (unread dot, last message), and it never does so while the composer has focus or a draft; (4) last, the Now card scrolls inside itself. An automatic fall to the bar is not stored as the person's collapse preference, and the chat reopens by itself when the room returns. The chat must not sit as a bar under an inspector that is mostly empty (seen in round 2 at 1440x900 in the approval state: a 10 px shortfall collapsed the chat above 300 px of blank inspector). Every height change in this column is animated (11.10). (r4) Step 4 is a `max-height` on the Now card itself (not on a wrapper), the card is measured without the cap, and a change of the cap is animated like any other height change (round 3 lifted it in one frame, a 104 px jump).
- (r1) Scroll edges: every region that scrolls on its own (plan column, inspector, chat body, docked pane body) fades its last 20 px with a mask while more content lies beyond that edge. A row is never cut in half against a hard edge, such as the top of the chat.

Breakpoints, by pane width (container query, not viewport):

| Pane width | Layout |
|---|---|
| 1180 px and up | three columns, plan track with every label and gate id |
| 860 to 1179 | plan column becomes a drawer over the map (toggle in the header); track shows the current label only |
| 560 to 859 | (r2) the Now card stays first: it sits in a full-width band between the header and the map, so an approval is never below the fold; the inspector and the chat stack under the map (map min-height (r3) 440 px; at 380 px a staff agent's label ran into the two-line legend); inspector max 280 px; chat 300 px |
| under 560 | the map becomes the lane tree (the docked layout), with the mini chat as a 46 px bar pinned to the bottom that opens to a 60 % sheet |

Under 768 px of window width the host forces full screen; the last row applies. No horizontal scroll at 390 px.

---

## 4. Shared vocabulary

### 4.1 Lifecycle phases (plan track order)

Intake (G-REQ), Design (G-DES), Approval (human, drawn only when the workspace requires a design approval), Planning (G-PLN), Implementation (G-IMP), Validation (G-VAL), Integration (G-MRG), Deploy readiness (G-DEP; shortened to "Deploy" only in the track), Audit (G-AUD). In a translation campaign the names stay the same; the pane never renames a phase.

### 4.2 Gate states (one vocabulary for ring segments, rail pills, track pips, gate lists and unit checks)

| State | Mark | Word | Notes |
|---|---|---|---|
| pending | outline, `idle-soft` fill | Not yet | |
| checking (`running`) | `run` fill, opacity pulses 1 to 0.45 over 1.6 s | Checking | host has a check in flight, or an agent is working this gate |
| pass | `ok` fill | Passed, hh:mm | |
| warn | `wait-fill` fill | Passed with a warning | soft gates only |
| fail | `bad` fill | Failed | |
| waiting | transparent with 1.5 px `wait-fill` outline; a diamond in the track | Needs you | human step |
| skip / off | faint outline, 60 % opacity; a short dash in the track | Off in this profile | |
| unknown | dashed outline, `ink-3` | No result | host could not compute it; never drawn as pass |

Gate order is fixed (REQ DES PLN IMP VAL MRG DEP AUD), so position also carries meaning; state is never colour alone (each state has a word in lists, tooltips and labels).

(r1) A gate that failed and is being retried is `checking`, with the word "Retrying, attempt 2", in the ring, the rail, the gate list and the tooltip alike. It never falls back to pending or "Not yet" while a retry agent is live, because that hides the failure that just happened.

### 4.3 Task status words (exactly one per task, in the state colour)

| Word | When | Colour |
|---|---|---|
| Up next | pending, dependencies not complete (shows "after 42") | ink-3 |
| Ready | pending, dependencies complete | ink-3 |
| In progress | in progress, no gate being checked | run |
| Checking Implementation (gate name) | a gate has state `running` | run |
| Retrying, attempt 2 | a retry agent is live | run |
| Failed at Implementation | a hard gate failed and no retry is live | bad |
| Waiting for you | `blocking.human_step` | wait |
| In review | status review | run |
| Complete | status complete | ok |

(r2) "In the state colour" holds on the map too: the station label's status word is `bad` for "Failed at ...", `wait` for "Waiting for you", `run` for checking, retrying and in progress, `ok` for complete, `ink-3` for ready and up next. Round 2 drew every station word grey, so a failed task read like any other. The ", 2 done" suffix stays `ink-3`.

### 4.4 Agent states

| State | Node ring | Row / label |
|---|---|---|
| spawning (`provisioning`) | dotted `run` ring | "Starting" |
| working (`running`) | `run` ring plus one thin arc rotating (agents 1.2 s, orchestrator 2.2 s) | activity text |
| waiting | static `wait-fill` ring | "Waiting for you" (orchestrator) or "Waiting on agents" |
| finished (`completed`) | `ok` ring, node at 50 % opacity | last activity, dimmed |
| failed | `bad` ring; one ripple (600 ms) when it fails | error summary in `bad` |
| interrupted / paused | `idle` ring | "Paused" |

Role glyphs: eight families (plan, code, data, test, review, security, translate, integrate), 14 px line icons inside the node. Role names come from the AIDLC agent spec id mapped to a display name ("python-developer" to "Python developer"). Retries show "attempt 2" in `ink-3` after the name. For two snapshot revisions after a handoff the row shows "from Test author" in `run`.

(r1) Name line fitting, in the lane tree and on the map: the role name and "attempt 2" never truncate. The "from ..." tag is all or nothing: when it does not fit whole it is replaced by a 12 px handoff arrow glyph in `run` whose tooltip and accessible name carry the full text. "fro..." or "attemp..." must never appear.

(r1) A task status word (4.3) never truncates anywhere: beside a rail it gets the room (the rail shrinks first, then the word drops to its own line under the rail); on a map station label it may wrap to a second line. (r3) Prefer the break at the comma before the count ("Checking Implementation," then "1 done"); break inside the status phrase only when the phrase alone is wider than the room up to the agent column.

---

## 5. Components and states

### 5.1 Tab chip (host dock strip, `sidebar.right.pane.tab.title`)

`AIDLC` plus a state dot and a short suffix.

| Run state | Dot | Suffix |
|---|---|---|
| off / not set up | none | none |
| before tasks exist | run | phase name ("Planning") |
| tasks running | run | `2/6` |
| campaign running | run | `122/214` |
| needs the person | wait, with a soft halo | "Needs you" |
| kit problem | bad | "Kit problem" |
| paused | idle | "Paused" |
| finished | ok | "Done" |

### 5.2 Header

- Docked: title (plan title, else the session title; one line, ellipsis), then one meta line in `ink-3`: "billing-service, standard profile, 2 of 6 tasks complete". In a campaign: "libgeo, C++ to Rust, about 40 min left" (ETA only when the campaign summary provides one).
- Full screen: title 18/24 and the same meta line at the left; the plan track in the middle; three stats at the right (figure over label): tasks complete `2/6` (campaign: units verified `122/214`), agents working, tokens (`37.1k`); then the plan-column toggle (only in the 860 to 1179 range). (r2) The toggle is a labelled control ("Plan", with a list glyph; (r3) "Campaign" in a translation campaign, because it names the column it opens, and that column is titled "Campaign"), not a bare panel icon: the host strip's sidebar icon sits 60 px above it, and two look-alike icons read as a mistake.
- (r1) The pane header draws no full-screen button of its own. The host dock strip directly above it already has the toggle (and the shortcut), and two identical icons 50 px apart read as a mistake. Full screen has one control.
- (r1) A stat with nothing to count yet shows an en dash, not `0`: before the plan exists the first stat reads "–" over "tasks", and tokens reads "–" until the first usage arrives.
- (r2) Stat labels agree in number: "1 agent working", "1 task complete", "1 unit verified". (r3) The singular applies only to a lone count. A stat drawn as a fraction names the whole set and stays plural: `1/6` over "tasks complete", `1/214` over "units verified" (round 3 drew "1/6 task complete"). The meta line already reads "1 of 6 tasks complete". Figures use thousands separators ("2,624 files", "1,800 units"), and an ETA over 90 minutes reads in hours ("about 5 h 35 min left").
- States: running, waiting for you, paused, stale (title and meta at 75 % opacity, meta ends with "as of 14:13"), finished.

### 5.3 Plan track

A 9-column (or 8-column, without Approval) equal grid. Each cell: a 13 px pip centred in its column, a 1.5 px connector from the previous pip's centre to this pip's centre, then the label and gate id **centred under the pip**.

| Pip state | Drawing |
|---|---|
| pending | `surface` fill, 1.5 px `line-2` ring |
| current | `run` ring with a 5 px `run` centre dot |
| checking | as current, centre dot pulses (1.6 s) |
| waiting (human) | amber diamond (rotated square), connector before it stays green |
| pass | `ok` fill; connector into it `ok` |
| warn | `wait-fill` fill |
| fail | `bad` fill |
| off | a 9 px dash in `line-2` |

Docked and narrow: only the current phase is labelled (11/14, 600); others are named in a tooltip on hover or focus. Full (pane 1180 px and up): every label, and the gate id under it (10.5/12; the Approval cell says "You").

Current phase rule (pure function, tested): if the host supplies `run.phase`, use it. Otherwise it is the earliest gate in lifecycle order that is not pass, warn or skip on at least one task that is neither complete nor held for a human; the Approval diamond is current while a design approval is open and no other task can proceed. A phase before the current one shows pass, warn or fail from the last gate check; a phase after it is pending.

### 5.4 Now card (always present, one place)

Docked: directly under the track. Full screen: top of the right column. It never floats over the map and never moves.

Structure, top to bottom:
1. State line: 7 px state dot, state word (phase name, or "Needs you", "Problem", "Paused", "Done"), clock time at the right (11.5 px `ink-3`).
2. Title: one sentence, at most two lines.
3. Detail: one or two sentences, `ink-2`, at most three lines (then ellipsis; full text in the tooltip and to screen readers).
4. Optional references: up to three file links (approval: the documents to review).
5. Optional actions: at most two buttons plus one text link.
6. Hairline, then the **needs line**: "Nothing needed from you." (`ink-3`) or "Needed from you: approve the design or ask for changes." ("Needed from you:" in `wait`, weight 600).

| Kind | Surface | Example title | Actions | Fine print |
|---|---|---|---|---|
| working | `surface-2` | "Retrying Task 42 after a failed migration" | none | |
| approval | `wait-soft` | "The design is ready for your approval" | Approve design (primary), Request changes; link "Open the design" | "Approving records a human review under your git identity. Agents cannot approve." |
| question | `wait-soft` | the orchestrator's question | "Answer in chat" (focuses the composer; in docked mode the main composer) | |
| held | `wait-soft` | "Held open: Task 43 has no review record" | "Show what is missing" (opens the task) | |
| paused | `surface-2` | "Paused after an error" | Resume (primary), "Show the error" | |
| problem | `bad-soft` | "The AIDLC kit stopped responding" | Retry the kit (primary), Show kit path | consequence sentence, see 9.3 |
| done | `ok-soft` | "Every hard gate passed. The plan is complete." | follow-up for any remaining soft warning; "Open the summary" | four stats line |

Rules:
- (r1) Honest titles: the done title says "All eight gates passed" only when all eight are `pass` for the whole plan. With any warned, off or unknown gate it says "Every hard gate passed" and the detail names what is left.
- (r1) The needs line matches the kind. Problem: "Needed from you: retry the kit, or check its path." Paused: "Needed from you: resume the run when you are ready." It reads "Nothing needed from you." only when the card has no primary action.
- (r1) The three-line clamp on the detail does not apply to the problem, held and approval kinds: a consequence or a request is never cut. Write those sentences to fit four lines at 368 px.
- (r2) The title clamp ("at most two lines") does not apply to the question kind: the title is the orchestrator's question and is shown whole at every width (round 2 cut it at 1100 px: "...share the 10 per minute export…"). Reference links (the documents to approve) never truncate: a path wraps at "/" boundaries, and if it must shorten it keeps the file name and shortens the folders in the middle.
- (r2) The card must agree with the pane: "Other tasks keep running" is only said while an agent is working; "in flight" counts every unit an agent is working on, including one that is being captured.
- Automatic recoveries do not alarm: a failed attempt that is being retried keeps kind `working`, the title explains the retry, and the needs line stays "Nothing needed from you."
- Title and detail may update in place (live counts) with no animation. A new event (`now.key` changes) cross-fades the content (320 ms) and is announced politely.
- After "Request changes" the card asks for a note: a two-line text field and "Send to the planner". The note is posted as a user message; the card returns to `working`.
- Buttons are disabled (real `disabled`) while the kit is down or while a click is in flight; a click in flight shows "Approving" on the button, no spinner.
- If the approve route is not available the card shows the exact command to run, with a Copy button, instead of the Approve button.
- The only toast in the pane confirms the person's own action ("Design approved", "Sent to the planner"), bottom centre, 3 s.

### 5.5 Detection strip (translation or large refactor, auto-detected)

A slim strip (not a card) between the track and the Now card (full screen: above the Now card in the right column), `run-soft` surface, R12, swap glyph: "Translation campaign detected: C++ to Rust, 48,210 lines in 312 files." then **Stop campaign** · **Why**. (r1) The strip never truncates: the sentence wraps (up to three lines) and, when the strip is under 400 px wide, the two actions move to their own row under the text. The promise that nothing in the source changes before approval lives in the Now card detail and in "Why", not in the strip. "Why" opens a small popover listing the detection signals in plain words. "Stop campaign" asks once ("Run this as an ordinary task instead? Evidence so far is kept.") and then the strip reads "Campaign stopped. Nothing was deleted. Say "start campaign" to resume." The strip leaves when the campaign design is approved; from then on "Stop campaign" lives in the plan column (full) and the facts footer (docked). The conversation shows the same notice as a system card.

### 5.6 Lane tree (docked; also the map's form under 560 px)

**Orchestrator row.** 36 px disc (ink fill, orchestrator glyph in `surface`), status ring per 4.4. "Orchestrator" 13/18 600; activity on the second line (one line, ellipsis). A 1 px `line-2` trunk runs down from the disc with an elbow into every lane in flight.

**Task lane header** (a button, `aria-expanded`):
- 26 px gate ring (8 segments, section 6.1 geometry scaled), task number 600, title (one line with an ellipsis while collapsed; the full title, wrapped, while the lane is expanded).
- Second line: the 8-pill rail (14 x 5 px pills, 3 px gap), then the status word (4.3), which never truncates (4.4).
- (r1) On the title line, at the right: folded-agent count in `ink-3` ("2 done"), chevron (rotates 90 degrees when open). The count's width is reserved from the start of the run, so the title does not re-truncate when the first agent folds.
- Hover or focus on the header shows the three-letter gate ids (REQ DES PLN IMP VAL MRG DEP AUD, 9.5 px, `ink-3`) under the pills without changing the row height (the label row is always reserved, 0 opacity until hover, focus or expanded).

**Inline task detail** (expanded lane; height animates with `grid-template-rows: 0fr to 1fr`, 300 ms):
1. Gate list, one row per gate **that has run, is running, or needs the person**: state dot, gate id (600), gate name, "hard" or "soft" in `ink-3`, state word and time at the right. Under a failed or warned gate: the top finding with its location, on a 2 px `bad` or `wait-fill` left rule, at most three lines; "2 more findings" loads the rest lazily. Under a retried gate: one history line per earlier attempt ("Attempt 1 failed at 14:20: alembic upgrade failed, duplicate column").
2. One folded line for the rest: "Not yet checked: Validation, Integration, Deploy readiness, Audit". Gates off in the profile: "Off in this profile: Deploy readiness".
3. Facts (two-column definition grid, 12.5 px): Requirements (pills; a pill opens the requirement), Sub-tasks ("1 of 3 done", then one row of segments, one per sub-task, at most six, each filled by its own progress on a visible `line-2` track, "+2 more"; (r1) never stacked full-width bars, where one finished sub-task reads as a full bar), Depends on, Review (verdict and seal time, or "No review record yet"), File (code face, opens the file in the sidebar).
4. "Gate results as of 14:14" in `ink-3`. (r1) This time is the newest result in the list; it is never earlier than a time shown on a gate row above it.

**Agent rows** (under the lane header, on a dashed branch; each row a button that opens the Agent layer): 26 px agent node, role name plus "attempt 2" / "from Test author", activity line (one line, ellipsis, `bad` when failed), elapsed time at the right ("1m 08s", updates once a second while working). Rows are in spawn order; a new row is appended at the bottom of its lane. (r1) A new row grows from zero height over 300 ms while it fades in, so the lanes below glide down instead of jumping. A finished agent's row dims to 50 % and stays 20 s, then folds (height collapses over 350 ms) into the "2 done" count.

(r1) No single-frame jumps in the docked column. Every change that moves content below it is animated: a row arriving or folding, a lane arriving, a lane moving between "in flight", "Up next" and "Complete" (the lane glides to its new place over 350 ms, first-last-invert-play), the staff lane leaving, the Now card changing height. Measured in round 1: the mockup moved lane headers 45 to 140 px in one frame 79 times in 16 s; the target is zero moves over 12 px in one frame. A lane shows at most four agent rows; more become "+3 more agents" (opens the Activity layer filtered to the task).

**Staff lane.** Agents with no task (intake, design, planning, inventory) hang under a lane titled with the phase ("Design and planning") and "No task yet".

**Sections after the lanes in flight:**
- "Up next" with a count and, when known, the next milestone ("Wave 2, due Nov 20"). One line per pending task: 16 px mini ring, number, title, dependencies at the right ("after 42, 45"). Lines are lane headers in compact form and expand the same way.
- "Complete" with a count. Up to three lines (16 px green ring, number, title, short commit at the right); more collapse behind "Show all 12".

**Empty before planning:** "Tasks appear here once the design is approved and the plan is written."

### 5.7 Facts footer (docked)

One R16 `surface-2` block, four rows (label left, value right): "9 requirements" (link, opens the Requirements layer) / "6 covered by passing tests"; "Last gate check" / "14:13, passed" (or "running", "failed: Audit", "never"); "Kit" / "0.2.0, orchestrated"; "Activity" (link, opens the Activity layer) / "31 events, 5 agents, 37.1k tokens". When guards blocked something: a fifth row "Guards" / "2 actions blocked" (link to the activity entries). During a campaign after design approval: a text link "Stop campaign".

(r1) Values that do not exist yet are words, not zeros: "not tested yet" instead of "0 covered by passing tests", "nothing yet" instead of "0 events, 0 agents, 0 tokens". "Last gate check" says "14:05, passed with 1 warning" when a soft gate warned.

(r1) **Facts bar (docked, pinned).** The footer block sits at the end of a long scroll, and requirements are one of the four things the person came for. So the docked pane also has a 36 px bar pinned to its bottom, outside the scroll, with a hairline above: "9 requirements, 6 passing" (link, opens the Requirements layer; coverage word in its state colour), then "Checked 14:13" with a state dot, then "Activity" (link) at the right. In the kit-problem and stale states it carries the "as of" time. It is hidden in the off, not-set-up and loading states.

### 5.8 Layers (docked) and Inspector (full screen): same content, two containers

- **Requirements**: count and source file; rows of id, title, coverage word (Passing in `ok`, Failing in `bad`, Static only in `wait`, Not run and No result in `ink-3`). Coverage turns green only for a tagged test that ran and passed. A row opens the requirement: title, file link, the tasks that cite it, covering tests (lazy).
- **Agent**: role, status pill, task link; model; tokens; elapsed; attempt; started by (orchestrator, or "handoff from Test author"); activity history (the last 12 entries with clock times); last error in `bad`; "Open this agent's conversation".
- **Activity**: the event list, newest first (clock time, sentence): agent started, failed, handed off, gate passed or failed, approval, task closed, guard denial. Filter chips: All, Agents, Gates, You.
- **Unit** (campaign): section 8.5.
- **Task** (full-screen inspector only): the same content as the inline task detail, with the full gate list (all eight rows) because the inspector has the room.

Inspector default (nothing selected): "Tasks in flight" (number, title, rail, status word; a row selects its station) and "Recent" (the six latest activity entries). Selecting a node shows its detail with a close button that returns to the default. Selection is marked on the map (2 px `run` ring) and in the plan column (`surface-2` row). (r4) Selecting or closing swaps the inspector's content at once, with no fold or grow: it is the person's own action, so the no-jump rule (11.10), which covers data updates, does not apply. Live updates to the view that is open still grow and fold.

(r2) The inspector follows the same no-jump rule as the docked column (11.10). A new "Recent" entry grows in from zero height at the top over 300 ms while the older rows glide down; several entries in one update arrive as one motion. "Tasks in flight" rows grow and fold the same way, and the "Recent" heading glides. Round 2 measured about 150 single-frame moves of 18 to 339 px in this column in a 34 s run. The model shown in the Agent and Unit detail is the session's configured model label, exactly as the host composer shows it, in the code face; it is data, never hard-coded text, and the pane adds no maker name or logo.

### 5.9 Plan column (full screen, 288 px)

1. "Plan" and the plan file name (opens the file). A "Why this order" disclosure shows the plan's overview prose (lazy, plain text).
2. Milestone groups in plan order: name, due date, "1 of 3"; "overdue" in `wait` when the snapshot says so. Under each: its task rows (number, title up to two lines, rail and status word). A row selects the station.
3. "Requirements" with "6 of 9 covered": rows of id, title, coverage word.
4. "Health": last gate check, kit version and mode, guard counters, "Activity, 31 events" link, and after design approval in a campaign "Stop campaign".

Before the plan exists: "Tasks appear here once the plan is written." Requirements already list as they are written. (r2) The plan file link is hidden until the plan file exists. Health uses words before there is data ("Activity, nothing yet"). Task rows grow in from zero height as the planner writes them, so "Requirements" and "Health" glide down instead of jumping (round 2: 52 to 231 px in one frame, once per task). A unit name or a parked reason in this column or the inspector wraps; it is never cut.

### 5.10 Mini chat (full screen only)

Purpose: prompt the main orchestrator without leaving the map.

- Container: bottom of the right column, `surface-2`, hairline above. Height `clamp(200px, 32%, 300px)` (r1: it is a small chat; see 3.2 for how it yields height to the Now card and the inspector).
- Header (40 px): 22 px orchestrator orb with its status ring, "Orchestrator", status word ("working", "waiting for you", "idle"), collapse chevron.
- Body: the session's real conversation in compact form (assistant text, tool rows as one-line summaries, approvals). It stays scrolled to the newest message unless the person scrolled up; then a "Jump to latest" chip appears. The top 24 px fades with a mask instead of clipping a line. The newest assistant message streams with a caret.
- Composer: one R20 field, placeholder "Message the orchestrator", grows from one to five lines; Enter sends, Shift+Enter adds a line; the send button is disabled while empty. While the orchestrator is working, a sent message follows the host composer's queue or steer behaviour and shows the same "Queued" state the main composer shows. Under the field, once, in `ink-3`: "Goes to this session's main agent."
- Collapsed: a 46 px bar with the orb, the last message on one line (ellipsis), and a `run` dot when something arrived while collapsed. Collapsed state is remembered per session. (r2) Only a collapse the person made is remembered; see 3.2 for the automatic fall to the bar.
- Mounting rule: the embedded conversation is mounted only while the pane is full screen and visible, and unmounted on exit, because the mini composer and the main composer share one draft; they are never visible together.
- Focus: entering full screen does not move focus. The composer is the last Tab stop of the pane. Escape in the composer blurs it; Escape elsewhere follows section 13.

### 5.11 Legend and tooltips (map)

Bottom-left of the map area, one quiet line: Working, Passed, Needs you or warned, Failed, "Rings show each task's 8 gates" (campaign: "Rings show each module's units"). Hovering or focusing a station shows one shared tooltip element listing its eight gates as "G-IMP Implementation: checking"; hovering one ring segment highlights that line. The tooltip never traps the pointer and closes on Escape.

---

## 6. The agent map (full screen, pane 560 px and up)

HTML buttons positioned with CSS transforms over one SVG for edges. No graph library, no canvas, no force simulation.

### 6.1 Nodes

- **Orchestrator**: 58 px disc (ink fill, glyph), status ring per 4.4, a soft radial glow (150 px radius, `run` at 13 %) behind it only while something runs. Under it: "Orchestrator" and its activity (two lines at most, centred).
- **Station (task)**: 48 px disc with the task number, wrapped by the gate ring: eight arcs in lifecycle order starting at 12 o'clock clockwise, each 45 degrees with a visible gap, 3 px stroke, coloured per 4.2. (r1) The eight gates must be countable: butt line caps (round caps closed the gaps in the mockup and the ring read as one progress arc), a 10-degree gap on the 48 px station and a 14-degree gap on the 26 px lane ring, and pending segments at the same 3 px width in `idle-mark` (r2; `idle-soft` at 6 % was invisible as an arc), not a thinner stroke. (r2) The 16 px ring on "Up next" lines uses a 20-degree gap; unknown is dashed, waiting is `wait-fill` at 55 %, off is `idle` at 60 %. To the right: title (two lines, clamp) and the status word (4.3; it may wrap, it never truncates) plus ", 2 done" when agents have folded. Pending stations at 62 % opacity. Selected: 2 px `run` ring.
- **Station (module, campaign)**: the ring is proportional (verified `ok`, in flight `run`, mismatch `bad`, parked `wait` outline), the centre shows percent verified, the label reads "31 of 41 verified, 2 parked".
- **Group station** (only when windowing, 6.2): disc with a count; label "12 complete" (green ring) or "9 up next" (idle ring), with a second line of at most two words ("Folded", "Not started") that fits the label width without an ellipsis. Selecting it scrolls the plan column to that group.
- (r1) **Before the plan exists** the map must look intentional, not empty: three ghost stations (dotted 48 px outlines at 40 % opacity, no numbers) sit on the arc where the first tasks will land, with one line beside the middle one: "Tasks appear here once the plan is written." Staff agents hang under the orchestrator as usual. The ghosts fade out as the first real station arrives.
- **Agent**: 28 px node (role glyph, status ring per 4.4) with a label to its right: role (plus attempt and "from ..."), and the activity on one line with a real ellipsis (`text-overflow` on the element that holds the text).

### 6.2 Geometry (pure function of the map box, the ordered station list and the seat table)

Inputs: map width `W`, height `H`; `top = 64` (room for the view switch), `bottom = 56` (legend); `span = H - top - bottom`.

1. One-sided fan only. Orchestrator centre: `cx = clamp(96, 0.12 * W, 140)`, `cy = top + span / 2`.
2. Label widths: station label `stW = clamp(112, 0.16 * W, 168)`; agent label `agW = clamp(160, 0.26 * W, 300)`. Agent column x (node centre): `ax = W - agW - 44`.
3. Stations: the display list has `N` entries in plan order. `y_i = top + span * (i + 0.5) / N`. With `dy = (y_i - cy) / (span / 2)`: `reach = clamp(ax - cx - 70 - (34 + stW) - 40, 80, 300)` and `x_i = cx + 40 + reach * (1 - 0.42 * dy * dy)`. This puts the stations on a shallow arc and always leaves at least 70 px of edge between a station's label and the agent column, which is what keeps labels from colliding.
4. Station budget: `maxStations = floor(span / 84)`. If the plan has more tasks than that, the display list is windowed: every task in flight (in progress, in review, failed, waiting) is always shown; the remaining budget is filled with the nearest pending and the most recently completed tasks, in plan order; hidden completed tasks become one group station at the top, hidden pending tasks one at the bottom. If tasks in flight alone exceed the budget, the map area scrolls vertically at 84 px spacing. (r4) A group station counts only tasks that exist. While the planner is still writing, places reserved for tasks that are not written yet stay empty; round 4 found "2 up next, Not started" on the 1100 px map beside a header that read "0/1 tasks".
5. `N` and every id come from the data. Nothing in the layout is hard-coded to a scenario.

### 6.3 Seats (why nothing jumps)

The agent column is a list of fixed seats with a 44 px pitch: `S = floor((span + 40) / 44)` seats, centred vertically in the map box; seat `k` has `y_k`.

1. **Assignment.** When an agent appears it takes the free seat whose `y_k` is closest to its station's `y` (tie: the lower index). Agents of one task therefore sit next to their station and their edges stay short.
2. **A seat belongs to its agent for life.** Agents that arrive, finish or fold never move another agent. A retry that the host marks as the same logical agent keeps the seat and shows "attempt 2".
3. **The only move an agent ever makes** is its own: when its `station` changes (campaign workers move between modules), it glides (560 ms) to the free seat nearest the new station. This is debounced: the agent must have been on the new station for 2 s. No other node moves.
4. **Folding.** A finished agent dims and keeps its seat for 20 s (wall clock), or until its task completes, whichever is first; a failed agent stays until its retry reports its first activity, at most 60 s. Then it fades (350 ms) and the seat is released. If the column is full when a new agent arrives, the oldest lingering finished agent folds at once.
5. **Overflow.** If every seat holds a working agent, further agents are not drawn; a "+3 more working" chip sits at the bottom of the column and opens the Activity view. The inspector's lists always include everyone. (The default limit on live subagents is 8; a 700 px map has about 16 seats.)
6. **Staff.** Agents with no station stack under the orchestrator on the left (44 px pitch, at most three, then "+n").
7. **Resize.** Seat `y` values are recomputed from the new box; seat indexes are kept. Only if the new `S` is smaller than an occupied index are the visible agents re-seated in spawn order, with a glide.
8. **Determinism.** Seats are computed in the pure model from the agent list sorted by `startedAt` (then id), never from render order, so two clients and a re-render agree. After a reload the live set is re-seated by the same rule.
9. Stations never reorder. A station added later takes its plan position and the others glide once (560 ms). Completed stations stay in place with a full green ring, so the map gains meaning over time.

### 6.4 Edges and handoffs

- Orchestrator to station: cubic curve with horizontal tangents, from the disc edge to the station disc edge.
- Station to agent: from the right edge of the station label to the agent node.
- Edge states: idle (hairline `line-2`), live (`run-line`), done (lighter hairline), failed (`bad` at 50 %), new (draws itself over 420 ms with a dash-offset animation).
- When a campaign worker changes station its old edge fades out (250 ms) and the new edge draws (420 ms). Edge paths are not morphed (no reliance on animating the `d` property).
- Handoff: a dotted quadratic arc from the agent handing off to the agent receiving (control point 80 px to the left of the agent column), fades in, a 3.5 px `run` dot travels along it in 760 ms (ease in-out, position from `getPointAtLength` in `requestAnimationFrame`, only while a pulse is in flight), the arc holds 500 ms and fades. A new agent spawned by a handoff fades in at the position of the agent that handed off and glides to its seat.

### 6.5 Docked equivalent

The lane tree has the same topology and uses the same node components: orchestrator, task lanes in plan order, agent rows in spawn order. A person who knows one view can read the other.

---

## 7. Timeline view (full screen, second view of the map area)

A two-segment switch "Map | Timeline" at the top-left of the map area (default Map; remembered per session). The timeline answers "who worked on what, when, and who handed off to whom", which the map cannot once agents have folded. It matters most for long runs.

- Time runs left to right; a dashed `run` "now" line sits at the right edge. The whole run fits the width up to 30 minutes; longer runs show the last 30 minutes and scroll horizontally (scroll stays pinned to now unless the person scrolled back).
- One lane per agent, 20 px tall, with a 150 px label column: status dot and agent name (most recent occupant). Lane 0 is the orchestrator for the whole run.
- Lane allocation is interval partitioning with first fit: a new agent takes the lowest lane (1 and up) whose last occupant ended more than 13 minutes ago, else a new lane at the bottom. A lane's occupant never changes while it runs; lanes never re-sort. Allocation is computed from the durable agent history in start order, so a reload draws the same lanes.
- Segments: a 6 px bar from spawn (or station change) to end (or the next station change). Colour is state only: current `run`, past `idle`, failed `bad` with a small cross at the end. The task number (or module name) is printed inside a segment when it is at least 18 px wide. Clicking a segment selects that agent in the inspector.
- Links: spawn as a dashed S-curve from the parent's lane, handoff as a solid S-curve with an end dot, each drawn at the moment it happened.
- Folding for scale: beyond 14 lanes, finished lanes older than the window fold into one "n finished agents" lane at the bottom.
- Updates on events; running bars grow on the 1 Hz clock with a 1 s linear width transition. No per-frame redraw loop.
- Footer line: "7 working, 2 finished, 1 failed and retried."

---

## 8. Translation campaign view

Shown when `session.campaign` is `translation` (auto-detected, no button). The lifecycle, the Now card, the map and the chat are unchanged; stations are modules and a campaign block is added.

### 8.1 Campaign block (docked: between the Now card and the lane tree; full screen: the plan column's first section, titled "Campaign")

1. Pair line: "C++ to Rust" 600, then "48,210 lines in 312 files, 214 units", then the stage word (Inventory, Design, Translating, Integrating, Verified).
2. One large figure, the only one in the pane: "122 of 214 units verified", with "8,311 of 48.9k lines" at the right.
3. Segmented state bar (6 px, full width) with a legend that carries counts: Integrated, Verified, In progress, Captured, Parked, Failed, Queued. Segments change width over 500 ms.
4. **Wafer in module rows**: one row per module (name at the left, percent verified at the right), one 8 px cell per unit in plan order (leaves first), wrapping inside the row. Cell colours: queued (outline), captured (`idle`), in progress (`run` at 60 %), checking or reviewing (`run`), verified (`ok` at 55 %), integrated (`ok`), parked (`wait` outline with hatch), failed (`bad`). Cells are buttons; selecting one opens its evidence (8.5). Above 600 units a cell stands for a fixed group of units (the legend says "1 cell = 10 units") and takes the least advanced state of its group; a row opens the module's unit list instead.
5. Evidence tiles (2 x 2 docked, one column in the plan column): **Equivalence** ("9,569 pairs match", "No open mismatches" or "3 open mismatches" in `bad`), **Unsafe budget** ("1 of 8 blocks", a segmented meter with used segments in `wait-fill`, "Each one has a justification comment"), **Source coverage** ("53 %", "238 carried tests, 8 min fuzzing"), **Lint** ("0 warnings", "Mapping-table rules enforced"; the tile names the target's linter, for example Clippy).
6. Before the campaign design is approved the tiles are replaced by one sentence: "Each unit is captured, translated, compiled, checked against the original and reviewed before it counts." No wall of zeros.

### 8.2 Lane tree and map in a campaign

Stations are modules in dependency order. The docked lane tree lists only modules with live agents ("Agents by module"), then "Up next" and "Complete" module lines with their percent. Agents follow the seat rules in 6.3; a worker that moves to another module re-seats by itself, nobody else moves.

### 8.3 On the bench (docked: after the lanes; full screen: inspector default, titled "Units in flight")

Up to five active units, chosen round-robin across stages so the list shows the pipeline, not five copies of one stage; (r2) a unit keeps its row for as long as it is on the bench (stable slots: a freed slot keeps its height until the next unit takes it, so rows never shuffle); when more units are in flight than rows, the list ends with "+26 more in flight" (opens the unit list); "9 in flight" as the count. Each row: unit name in code face, a five-step check track (Captured, Compiles, Equivalent, Reviewed, Integrated; same state vocabulary as gates; labels CAP COM EQV REV INT on hover, focus and in the unit view), the agent, and a step sentence ("cargo check, repair round 2 of 6", "Not equivalent: input 217, expected -0.0, got 0.0" in `bad`).

### 8.4 Parked

"Parked, bridged to the source build" with a count; each row: unit, reason, bridge ("FFI stub"), and "needs a person or a stronger model".

(r2) The parked reason is the sentence that tells the person what is needed ("Needs a person or a stronger model"); it wraps to as many lines as it needs and never ends in an ellipsis.

### 8.5 Unit view (layer or inspector)

Unit name, module, state pill, the five-step track with labels, evidence level ("differential and fuzz", "tests only", "static", "parked"), then a definition list: golden pairs "406 of 406 match", fuzz parity "60 s, 26,658 runs, 0 differences", coverage of the source unit, lint, unsafe blocks, attempts and repair rounds, model, target file (opens it). Evidence is fetched lazily when the view opens.

### 8.6 Campaign Now card and finish

Working: "Translating units, leaves first" / "122 of 214 units verified, 9 in flight, 1 parked behind an FFI bridge." Approval: the campaign design (mapping rules, behaviour policy, unsafe budget). Done: "Translation verified. 212 of 214 units are in Rust." with stats (lines verified, differential cases, unsafe blocks, parked) and "Open the evidence report". Tab chip: `122/214`.

---

## 9. Whole-pane states

(r2) In full screen the off, not-set-up and loading states are centred in the pane (one column, max 520 px, centred both ways). Round 2 drew them as a 380 px block against the left edge of a 1440 px canvas. While loading, the tab chip reads "Starting", the same word as the card, not a phase name. (r3) Centred means the visible content is centred: the column is as wide as its text (max 440 px for off and not set up), or the text fills the column. Round 3 centred a 520 px column whose text wrapped at about 300 px, so the block sat about 110 px left of centre.

### 9.1 AIDLC off for this session
Track dimmed (all hollow). Heading "AIDLC is off for this session". Three plain lines: "AIDLC starts by itself when a request needs a plan, or when it looks like a large refactor or a code translation."; two example requests in `ink-2`; "Approvals stay with you." A hint in code face: `/aidlc on`, and one text link "Turn on now". No primary button.

### 9.2 Not set up in this workspace
"Set up AIDLC in billing-service". What will be written: "About 250 files under aidlc/ and docs/, profile standard. Everything runs on this computer." Buttons: Set up AIDLC (primary), Preview the files. Note on how to remove it. Nothing is written before the click.

### 9.3 Kit problem
Now card kind `problem`: "The AIDLC kit stopped responding" / "aidlc status timed out after 30 s at 14:19. Gate results below are from before that time. Guards are failing open, so writes under aidlc/reviews are not being checked." Actions: Retry the kit, Show kit path. Every kit-derived block (track, rings, rails, gate lists, requirements coverage, facts) is desaturated to 55 % and labelled "as of 14:13". (r1) That includes the station rings on the map, and the map legend gains "Gate results as of 14:13". The needs line reads "Needed from you: retry the kit, or check its path." The agent tree stays live, because it is Cortex data. Approve buttons are disabled.

### 9.4 Stale check
When the last gate check is older than the latest change (`health.check.result` is `stale`): the facts row reads "Last gate check: 14:13, out of date", gate times show in `ink-3`, nothing else changes.

### 9.5 Loading
Until the first snapshot arrives: title from the session, track dimmed, one line "Reading the plan". No skeleton shimmer. After 4 s without a snapshot: Now card kind `problem`, "The plan could not be read", with Retry.

### 9.6 Paused and held
Paused (the run loop stopped after an error or a restart): Now card kind `paused`; orchestrator ring `idle`; agents show "Paused"; tab chip "Paused". Held (the stop guard kept the turn open): Now card kind `held`. (r2) While paused, every task keeps the status word it had ("Retrying, attempt 2" stays, without the pulse and in `ink-2`), so the plan and "Recent" still agree; it does not fall back to "In progress". A held or question state shows no task as "In review" or "Checking ..." unless its rail shows the gates that word implies.

### 9.7 Finished
Now card kind `done` with four stats: tasks closed, requirements covered (naming any static-only exception), agents used and retries, elapsed. Every pip passed or warned, every ring full, edges settle to hairlines, the orchestrator ring turns green, the glow fades, all tasks under "Complete". The timeline shows the whole run. The mini chat header says "idle".

### 9.8 Campaign stopped
The detection strip reads "Campaign stopped" (5.5); the campaign block is removed; the run continues as an ordinary plan.

### 9.9 Zero and partial data
Never render "x of 0", and never a row of zeros (r1): header stats show an en dash and facts rows show words until there is something to count (5.2, 5.7). With no tasks: the lane tree shows the orchestrator, any staff agents and the empty sentence. With no requirements: "No requirements written yet." With no agents: "Orchestrator" alone, and the stat reads 0. A block the host could not compute is shown as "Not available" with the reason from `health`, never as old data.

---

## 10. Motion

Easing `cubic-bezier(.2,.8,.2,1)` unless stated. Use the app motion tokens where they exist.

| Event | Motion | Duration |
|---|---|---|
| Agent spawned | fades in at its station (or at the agent that handed off), glides to its seat; edge draws | 560 ms glide, 420 ms draw |
| Agent activity changed | new text rises 3 px and fades in | 220 ms |
| Agent status changed | ring and fill cross-fade | 250 ms |
| Agent failed | one ripple from the node | 600 ms, once |
| Handoff | arc fades in, dot travels, arc fades | 760 ms travel, 500 ms hold |
| Agent row arrives (docked) | row height grows from zero while it fades in; lanes below glide (r1) | 300 ms, or longer by the distance rule below (r2) |
| Agent folded | fades in place; docked row height collapses | 350 ms |
| Lane changes section (docked) | the lane glides to its new place on both axes (the 42 px indent change included); neighbours glide (r1, r2) | 350 ms, or longer by the distance rule below (r2) |
| Inspector, plan column or chat changes height (full screen) | rows grow in or fold; what is below glides (r2) | 300 ms, or longer by the distance rule |
| Campaign worker changed module | glides to its new seat; old edge fades, new edge draws | 560 ms |
| Station added | grows from the orchestrator and glides to its slot; others glide once | 560 ms |
| Gate state changed | segment, pill and pip colours cross-fade | 300 ms |
| Gate being checked | opacity pulse on that mark only | 1.6 s loop |
| Phase advanced | pip fill cross-fades, connector turns green | 300 ms |
| Now card new event | content cross-fades and rises 3 px | 320 ms |
| Lane expands | grid rows 0fr to 1fr; chevron rotates | 300 ms / 250 ms |
| Layer opens (docked) | slides 24 px from the right and fades; focus to Back | 280 ms |
| Wafer cell or bar segment changes | colour cross-fade; segment width | 350 ms / 500 ms |
| Working | one thin arc rotates (orchestrator 2.2 s, agents 1.2 s); glow behind the orchestrator | continuous |
| Timeline bars | width grows with a 1 s linear transition on the clock tick | continuous while running |
| Chat stream | text as the stream delivers it; caret blinks | |

Never animated: counters counting up, section order, lane order, station order, anything on a timer alone.

(r2) Distance rule for layout glides (docked column, inspector, plan column, chat): all glides that are in flight share one clock, with duration `max(base, 2.6 ms per px of the longest remaining move)`, ease-in-out, capped at 2.2 s. A flat 350 ms ease-out moves a 140 px glide about 27 px in its first frame, which breaks the 12 px rule (11.10). A glide corrects both axes: round 2 found that lanes moving from "Up next" into flight snapped 42 px sideways in one frame while the vertical move was smooth. Enter motion of a new map node (a station or agent travelling to its seat) is not a layout glide and keeps its 560 ms.

(r3) Motion never breaks the layout. Round 3 met the 12 px rule with transform glides alone, and for 0.4 to 4 s at a time rows were drawn on top of each other (lane 42 over lane 43; "Health" over the campaign wafer; bench rows stacked on one line) or a hole was left where a block had been (60 to 80 px above and below the Now card after the detection strip closed). The rules:

1. **Size changes are real layout.** A block that appears, leaves or changes height animates its own height (or grid row) on the shared clock, clipped, so the blocks after it are pushed and pulled by layout. A transform glide may only correct a move that layout has already made; it is never the only thing keeping two blocks apart.
2. **No overlap, in any frame.** Two sibling blocks (lanes, rows, sections, cards) never intersect by more than 4 px while both are more than half opaque.
3. **No holes.** The space of a block that leaves closes in the same animation as the block fades; it is never left open while the rest catches up.
4. **No gliding through neighbours.** A row that changes its order among its siblings, or moves to another section ("Up next" to in flight, in flight to "Complete"), folds out where it was and grows in where it now belongs. It does not travel across the rows between.
5. **New data retargets, it does not restart.** When an update lands while glides are in flight, each element continues from where it is drawn now toward its new place. The clock is not reset to the full duration, so under a steady stream of updates the layout still settles and never lags behind the data by more than one glide.
6. **Placeholders leave first.** Empty-state text on the map ("Tasks appear here once the plan is written.", "Modules appear here once the inventory is planned.") and ghost stations fade out (150 ms) before the first real station arrives; round 3 drew the sentence through the `mesh` label.
7. **A campaign worker's own re-seat** (6.3 rule 3) is a deliberate, followed move and is exempt from the 12 px rule, but its duration grows with distance: `max(560 ms, 2.6 ms per px)`, ease-in-out (round 3 measured 16 px per frame on a 236 px move at 560 ms).

(r4) Decisions after round 4:

- **Speed budget replaces the fixed durations for layout motion.** Height changes in a column (docked scroll, plan column, right column) are driven by one budget per column: the sum of all height changes moves at no more than 0.5 px/ms and no more than 5 px between two drawn frames, each block keeps one velocity that is retargeted by new data, ease-in by capped acceleration, ease-out over about 70 ms. This is the normative rule; it is what makes rules 1 to 5 hold under any stream of updates. The 300 and 350 ms rows in the table above and the (r2) distance rule are now guidance for short moves only (a one-row change still lands in about 300 ms; a 300 px block takes about 0.7 s). Measured in round 4: 0 overlap frames, 0 moves over 12 px and no hole in 16 runs.
- **A spawning node's label waits for its seat.** While an agent or station travels from its origin to its seat, only the node is drawn; its label fades in (260 ms) as it arrives. Round 4 found three or four labels stacked on one another and on the station's own label for about 150 ms at each batch spawn in a campaign.
- **Selection is instant** (see 5.8).

Reduced motion (`prefers-reduced-motion: reduce`, and the app setting if one exists): every transition and animation is off. State changes are instant. A working node shows a static partial arc. A handoff is the dotted arc held for 1.2 s with no dot. The timeline updates on events only. The information is identical.

---

## 11. Real-time rules

1. The pane renders only from pushed data: the `aidlc` projection (snapshot) and the live agent tree. No polling. The old 15 s badge poll is removed.
2. One 1 Hz clock, running only while something is working and the tab is visible; it updates elapsed-time text and timeline bar widths, nothing else.
3. Keys are stable ids (task id, gate key, requirement id, agent id, unit id, module id). A projection frame re-renders only the components whose slice changed.
4. Layout recomputes only when the map box, the station list or seat membership changes, never on activity text.
5. Activity text may change many times a second during tool bursts; the view shows at most one change per 250 ms per agent (latest wins).
6. Enter animations are keyed to first appearance of an id, so re-renders never replay them.
7. Screen-reader announcements are merged and throttled (section 13).
8. While the tab is hidden nothing animates and the clock stops; on return the view renders the current state with no catch-up animation.
9. Focus, selection, scroll position, expanded lane, open layer and the chat draft survive every update.
10. (r1) Nothing the person is reading moves more than 12 px in one frame because of a data update. In the docked column every height change is animated (5.6); the e2e stability test asserts it by sampling lane-header positions every frame through a scripted run. (r2) The rule covers both axes and both layouts: the test samples `top` and `left` of lane headers, agent rows and section headings in the docked column, and of the Now card, inspector headings and rows, plan-column rows and the chat in full screen. Elements that are entering (first appearance of an id) are exempt. (r3) The same test asserts the no-overlap rule of section 10 in every frame (sibling blocks intersecting by more than 4 px while both are over 50 % opaque: target 0), in docked and full screen, general and campaign, at normal and double speed. A probe that only measures how far things move passes a layout whose rows glide through each other.
11. (r1) What the pane says must agree with itself in every frame: the orchestrator's activity never names an agent that has finished, a held task has no live reviewer, "as of" is never older than a time printed beside it. (r2) Also: an agent's activity never names a unit or task that is already verified or complete (when the queue drains the agents go idle and fold); the working-agent count, the "in flight" counts and the Now card sentence are computed from the same list; a status word never claims more than its rail shows. (r3) The "Checked" time in the facts bar and Health is the kit's last check: while units are being verified it advances with them, and if it falls behind the latest change it takes the stale style (9.4). A green "Checked 14:06" beside a Now card stamped 14:19 is a contradiction. (r4) The Now card is replaced when the thing it describes ends: "wave 1 is reviewed" does not stay up after wave 1 has closed, and "Integrating" does not stay up in the Audit phase. An activity line says "closed with every gate passed" only when all eight are `pass`; otherwise "closed, every hard gate passed" (same honesty rule as the done title, 5.4).

---

## 12. Data contract (host to pane)

The pane only reads. It never runs the kit. Two pushed inputs, plus lazy routes and a few action routes.

### 12.1 Snapshot (the `aidlc` projection, folded from `aidlc/snapshot` session events appended only on a real change)

Base: the normalized snapshot in `maps/aidlc-kit.md` section 7 (`v`, `rev`, `at`, `session`, `workspace`, `kit`, `config`, `plan`, `requirements`, `tasks`, `approvals`, `team`, `runs`, `health`). Additions this design needs (all derived by the host; none are kit source text):

| Field | Shape | Used by |
|---|---|---|
| `run` | `{ id, kind: "general" or "translation", state: "running" / "waiting_human" / "held" / "paused" / "finished" / "cancelled" / "failed", phase: gate key or "approval", started_at, ended_at }` | header, track, tab chip, states |
| `config.design_approval` | `"off"` / `"status"` / `"record"` | whether the Approval diamond exists |
| `now` | `{ key, kind: "working" / "approval" / "question" / "held" / "paused" / "problem" / "done", title, detail, ask, at, refs: [{ label, path }], actions: [{ id, label, primary }] }` | Now card. If absent the pane derives a plain sentence ("Implementation, 3 agents working") |
| `tasks[].gates[].status` | adds `"running"` (host check in flight, or an agent is working this gate) and `"waiting"` (from `blocking.human_step`) | rings, rails, lists |
| `tasks[].gates[].previous[]` | `{ status, message, at, attempt }` | retry history |
| `tasks[].milestone` | milestone name | plan column grouping |
| `health.check.gates` | `{ [key]: "PASS" / "WARN" / "FAIL" / "SKIP" }` | track pips |
| `team.live[]` | adds `station` (task id or module id, null for staff), `attempt`, `retryOf`, `handoffFrom`, `model` | lanes, seats, labels |
| `team.edges[]` | adds `at` | handoff pulse, timeline links |
| `team.history[]` | `{ agentId, role, station, from, to, outcome: "done" / "failed" / "moved", parent, retryOf }`, capped to the latest 300 segments | timeline, folded counts |
| `detect` | `{ kind, pair: { from, to }, lines, files, score, signals: [text], reversible, at, stopped }` | detection strip, "Why" |
| `campaign` | see 12.2 | campaign view |

Rules: every kit-derived block carries `as_of`; a block the host could not compute is `null` with a reason in `health`; strings from task and requirement files are text, never HTML; no names or emails from team files; human-only commands appear only inside `approvals` and are never shown unless the approve route is unavailable.

### 12.2 Campaign block (from the campaign ledger summary and the folded unit log)

```
campaign: {
  id, stage: "inventory" | "design" | "running" | "integrating" | "done" | "cancelled" | "paused",
  pair: { from, to }, files, loc: { total, verified }, eta_minutes,
  totals: { queued, captured, in_progress, verified, integrated, parked, failed },
  modules: [{ id, name, order, total, verified, parked, in_flight }],
  units: "<compact state string, one character per unit in plan order>" plus unit_index: [{ module, count }],
  active: [{ id, name, module, step, state_by_step: [5 states], agent, attempt, round, message }],
  parked: [{ id, name, module, reason, bridge }],
  evidence: { golden: { matched, total }, mismatches: [{ unit, summary }], fuzz_seconds, coverage_src, lint: { tool, warnings } },
  unsafe: { budget, used, justified }
}
```

Above about 2,000 units the host sends counts by state per module instead of the unit string, and the wafer draws grouped cells. A 214-unit campaign is under 8 KB.

### 12.3 Live agent tree (client-assembled, `maps/runtime.md` section 7)

`AgentNode { id, parentId, depth, label, role, status, activity { tool, text, since }, steps, toolCalls, tokens, startedAt, endedAt, lastError, children }` from the parent's `subagentCatalog` (edges), each child's `agentActivity` projection, `tokenUsage`, `modelSelection`, `subagentTiming` and the session status store. The snapshot's `team.live[]` tags each child id with `station`, role, attempt and handoff. An agent with no tag is staff.

### 12.4 View model (pure `model.ts`, unit-tested)

`derive(snapshot, agentTree, uiState, now) -> { chip, header, track[], nowCard, lanes[], upNext[], complete[], stationsDisplay[], seats{}, edges[], handoffs[], timeline{ lanes[], segments[], links[] }, campaign, facts, announcements[] }`. Seat assignment, station windowing, phase derivation, status words, timeline lane allocation and announcement merging all live here.

### 12.5 Lazy routes (GET, same-origin, session-scoped)

`/api/aidlc/task?id=` (all findings), `/api/aidlc/doc?path=` (plan overview, requirement text; path must be inside the workspace's AIDLC docs), `/api/aidlc/requirement?id=` (covering tests), `/api/aidlc/campaign/unit?id=` (evidence record).

### 12.6 Actions (POST, CSRF-protected, user gesture only, never reachable from a tool call or model output)

`/api/aidlc/approve { task, gate }` (runs the kit's human command under the person's git identity), `/api/aidlc/request-changes { task, gate, note }` (appends a user message and resumes), `/api/aidlc/campaign/stop`, `/api/aidlc/kit/retry`, `/api/aidlc/run/resume`. Each returns the new `rev`; the pane waits for the snapshot rather than patching its own state.

---

## 13. Accessibility

- The pane is a landmark (`aside`, "AIDLC"). Headings: Plan, Requirements, Tasks, Team, Campaign.
- Plan track: a list; each item's name is the full sentence ("Design approval: waiting for you", "G-IMP Implementation, hard gate, in progress"); the current item has `aria-current="step"`.
- Now card: a polite live region that announces only when `now.key` changes, debounced 400 ms. Buttons are real buttons; disabled means `disabled`.
- Lanes: lane headers are buttons with `aria-expanded` and `aria-controls`; the name summarises the task ("Task 43, Resumable backfill job, failed at Implementation. 3 of 8 gates passed."). Up and Down move between lane headers. The gate list is a list; each gate reads as one sentence.
- Map: one group with a roving tabindex, so the map is a single Tab stop. Arrow keys move to the nearest node in that direction (score: distance along the direction plus 2.2 times the distance across it). Home goes to the orchestrator. Enter or Space selects the node. Each node has a full name ("Tester, failed: 2 failed: test_cursor_resume, test_resume_after_crash").
- The map and the timeline each have a visually hidden table (agent, role, task, status, doing, started) that stays current and is the non-visual equivalent of the picture.
- Wafer cells are buttons named "codec::varint::decode_signed, failed". Above 200 cells the wafer is one Tab stop with arrow-key movement.
- Announcements: one polite region for agent started, agent failed, approval needed, task complete, run complete. Events within 1.2 s are merged into one sentence; at most one announcement every 5 s; routine progress is never announced.
- Escape order: close the tooltip or popover, close the layer, clear the selection, leave full screen. Escape never leaves full screen while focus is in the composer.
- Full screen toggles with the host strip's control and its `pane.fullscreen.toggle` shortcut (r1: the pane has no button of its own); focus stays on the control that was used.
- Mini chat: labelled textarea, Enter sends, Shift+Enter new line; the message list is a polite live region.
- Contrast: text tokens meet 4.5:1 on their surfaces in both themes; state colours used for text use the darker `wait` / `bad` / `ok` values, fills use the fill values. State is never colour alone.
- Reduced motion: section 10.
- Target sizes: every button at least 24 x 24 px; lane headers and agent rows at least 40 px tall.

---

## 14. Implementation notes

- **Mount**: right-Sidebar tab type `kind: 'aidlc'`, id `@cortex/aidlc/pane`, `keepMounted: true`, body in `sidebar.right.pane.tab`, live title in `sidebar.right.pane.tab.title`. Auto-open once per session on the first AIDLC turn or on campaign detection (the `watchFirstWorkflowRun` pattern); never re-open after the person closed it. The header badge's "Open plan" action opens it too.
- **Full screen**: read `useTabInfo().sidebar.fullscreen`; layouts switch by container query. (r1) The strip control and its shortcut are the only toggle, so no `setFullscreen` addition to the right-sidebar service is needed for the pane.
- **Mini chat**: embed the real conversation (`conversation.content`, `variant: 'embedded'`, fixed chat view), mounted only in full screen. If the embedded variant cannot be styled to the compact form, fall back to a custom list over `useConversation(c => c.views.get('chat'))` with `inputActions.setDraft` and `submit`.
- **Code**: `integrations/aidlc/src/pane/`: `Pane`, `Header`, `PlanTrack`, `NowCard`, `DetectStrip`, `LaneTree` (`Lane`, `AgentRow`, `TaskDetail`), `GateRing`, `GateRail`, `GateList`, `Facts`, `Layer`, `Inspector`, `PlanColumn`, `Map` (`MapNode`, `Edges`, `Handoff`), `Timeline`, `Campaign` (`Wafer`, `StateBar`, `EvidenceTiles`, `Bench`, `Parked`, `UnitView`), `MiniChat`, `StateScreen`, plus pure `model.ts`, `layout.ts` (stations, seats), `timeline.ts`, `copy.ts` (every sentence in one file). React 18, hand-written CSS in one injected sheet with scoped `aidlc-` classes and nesting; no new libraries, no canvas, no network, no bundled fonts.
- **Performance**: `React.memo` per node, lane, wafer row; the wafer is one memoised component keyed by the state string; map nodes are absolutely positioned buttons moved with `transform`; `ResizeObserver` on the map box; `requestAnimationFrame` only while a handoff pulse is in flight. Backport the upstream dock fix that keeps tab bodies out of per-frame float re-renders before shipping.
- **Tests**: model tests (phase rule, status words, seat stability across spawn / finish / fold / retry / module change / resize, station windowing, timeline lanes, announcement merging, zero-data cases); a jsdom test per component state; a Playwright e2e modelled on the agent-team panel test with aria snapshots for docked, full screen, approval, translation, kit problem, off, not set up and finished; a stability e2e that asserts no node other than the one that changed station has a different transform between frames.

---

## 15. What to avoid

Design:
- A second attention card, a floating card over the map, banners stacking, or toasts for system events.
- Bilateral or radial layouts, force-directed layouts, physics, draggable nodes, zoom and pan.
- Re-packing, re-sorting or re-centring anything because another item arrived or left.
- Spinners, skeleton shimmer, counters that count up, perpetual decoration beyond the working arc and the checking pulse.
- A wall of zeros before data exists; "x of 0"; old kit results shown as current; unknown drawn as passed.
- Eight filled pills per task as the primary gate display in lists (too loud at six tasks); use the ring, the rail and the inline list.
- A serif or bundled display face; any font or asset fetched from the network.
- Cost in currency, model-maker names, or any vendor branding in pane text.
- Auto-moving focus (to the composer or anywhere else) when data changes or full screen toggles.
- An Approve action reachable from anything but a real click by the person.

Defects seen in the proposal mockups that must not carry over:
- Phase labels offset from their pips in the full-screen track (first label left of its pip, last label right of it).
- Agent activity text cut by the column edge with no ellipsis; "+2 mor..." truncation of the overflow chip (the chip must never truncate).
- Station count and ids hard-coded to the scenario.
- Campaign agents re-seated whenever team membership changed.
- Two names for one phase ("Build" and "Implementation").
- Task detail replacing the whole docked pane.
- "0 of 0 tasks through", and a full-screen view that is mostly empty early in the run (the map, the Now card and the requirements list must make the early state look intentional).
- A 10 Hz redraw loop for the timeline.

Defects seen in the merged mockup in review round 1 that must not ship:
- Any truncated status word ("Checking Implem...", "Retrying, attem...", "Failed at Implementa..."), truncated name-line suffix ("attempt 2 fro...", "attemp..."), truncated detection strip ("48,21...", "Source stays...") or truncated group-station line ("Waiting for earlier ta...").
- Gate rings whose segments merge into one arc.
- Lanes that jump in one frame when an agent row arrives or a lane changes section.
- A row cut in half where the inspector meets the chat; "Recent" with its rows hidden behind the chat; "Nothing yet." wrapped onto two lines.
- "All eight gates passed" beside two amber pips; "Nothing needed from you." under a Problem card with a primary button; a clamped kit-problem consequence.
- Sub-task bars where one finished sub-task looks like a full bar.
- Two full-screen icons stacked in the top-right corner.
- Zeros before data exists ("0 tasks planned", "0 events, 0 agents, 0 tokens"); a lone orchestrator on an empty full-screen map.
- Bright map rings in the kit-problem state; lowercase state pills ("working", "verified": use sentence case); a timeline lane label cut mid-word ("Database developer, at...").

Defects seen in review round 2 that must not ship (r2):
- A lane that snaps sideways when it changes section; inspector, plan-column or chat content that moves more than 12 px in one frame.
- A truncated question title, approval document path, unit name or parked reason.
- The mini chat collapsed to its bar above a mostly empty inspector.
- Grey status words on map stations ("Failed at Implementation" in grey).
- "1 agents working"; "2624 files"; "about 335 min left".
- Agents shown working on units that are already verified ("0 in flight" beside six busy agents); "Other tasks keep running" with no agent working; "In review" on a task whose rail shows three gates.
- Off, not-set-up or loading content pinned to the left edge in full screen.
- A plan file link before the plan exists; "Activity, 0 events".
- The Now card below the fold in the stacked (560 to 859 px) layout.
- A plan-column toggle that looks the same as the host strip's sidebar icon directly above it.

Defects seen in review round 3 that must not ship (r3):
- Rows, lanes, sections or cards drawn on top of each other while something animates (lane over lane, "Health" over the campaign block, bench rows on one line, "Recent" through the bench).
- A hole left where a block closed (above the Now card after the detection strip leaves) while the rest of the column catches up.
- A layout that lags behind the data because every update restarts the glide.
- Placeholder text or ghost stations still visible under arriving stations.
- "1/6 task complete".
- A centred empty state whose text is narrower than its column, so it reads off-centre.
- A green "Checked" time many minutes behind the clock in a running campaign.

Defects seen in review round 4 that must not ship (r4):
- A group station that counts tasks the planner has not written yet.
- Labels of spawning nodes stacked at their origin.
- A Now card that still describes a finished wave or phase, stamped with the current time.
- "Closed with every gate passed" on a task that has a gate with no result.

---

## 16. Dependencies and risks

1. **Snapshot additions** (12.1, 12.2) do not exist yet: `run`, `now`, gate `running` / `waiting`, `previous`, `team.live` tags, `team.history`, `detect`, `campaign`. Without them the pane still renders (plan, tasks, pass/fail gates, plain agent tree) but is quieter. Owner: the AIDLC host work.
2. **Per-task gates are derived** (the kit checks the workspace, not a task). Every gate list shows "as of"; results the host cannot attribute to a task are `unknown`.
3. **Approval route** must exist, be CSRF-protected, run only from a click, and be blocked for agents. If absent, the card shows the command to copy.
4. **Full-screen control** is the host strip's (r1); no core change is needed for it.
5. **Embedded conversation styling**: the compact mini chat depends on the embedded variant accepting pane styling; fallback is specified in section 14.
6. **Many tasks**: handled by station windowing and group stations; very wide plans read better in the plan column than on the map.
7. **Many agents**: seats cap what the map draws; lists always carry everyone.
8. **Huge campaigns**: grouped wafer cells above 600 units, counts-only snapshot above about 2,000.
9. **Event volume**: per-tool-call projection frames across many children; mitigated by memoised slices, the 250 ms activity throttle and the upstream projection performance fixes.
10. **Reduced-motion and theme tokens**: two state aliases (success green, warning amber) may be missing in the theme; define them once, pane-local, from the static palette if so.
