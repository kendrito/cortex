# Cortex 0.2.0-rc.2.cortex.4: hand-off package

This branch hands the "Cortex next" build to the team that will test it. The work was done and reviewed
on one development machine. **No live test against the real model has passed yet.** All live testing
happens with the receiving team.

## What this branch contains
- **The code.** It is all in this repository:
  - the upstream backport (184 units taken from DeepSeek Harness up to `origin/master` at `e8f7b93a34`, keeping the `0.2.0-rc.2` baseline);
  - first-class AIDLC in `integrations/aidlc`, with the vendored kit and parsers;
  - the redesigned live AIDLC pane, translation and refactor campaigns, and resizable full-screen panels.
- **The hand-off documents** in this folder. Read them in this order:
  1. [HANDOFF.md](HANDOFF.md): what was built, the architecture in brief, how to build and run it, risks and open items.
  2. [STATUS.md](STATUS.md): what is proven, what is not, and the result of every live scenario run so far.
  3. [TEST-PLAN.md](TEST-PLAN.md): the full test plan (setup, the order of work, scenarios L1-L19, triage of model mistakes versus product bugs, the manual UI checklist, the exit bar).
- **The test rig** in [aidlc-rig/](aidlc-rig/): the live-scenario scripts L1-L19, the lane tooling and the session-log decoder. Copy this folder out so that it sits **beside** the Cortex checkout (its `lanes.json` expects `../cortex`), as `aidlc-rig/RIG.md` describes.
- **The plans and the design** in [cortex-next/](cortex-next/):
  - `MASTER-PLAN.md` and `upstream/BACKPORT-PLAN.md`;
  - `design/FINAL-DESIGN.md` and `design/final/mockup.html` (the reference the pane must match);
  - the parity probes and `parity/DEVIATIONS.md`;
  - the release-note draft;
  - the final build-check report, the owner's decisions and the toolchain notes.

  The parity screenshots are not included. `parity/shots.cjs` makes them again.
- **How the demo video was made** in [demo-video/HOW-THIS-VIDEO-WAS-MADE.md](demo-video/HOW-THIS-VIDEO-WAS-MADE.md): the tools, method and settings behind the Cortex + AIDLC demo video, and a checklist to make another one.
  The video itself, full quality (1080p, 1:53, 52 MB), is [demo-video/cortex-aidlc-demo.mp4](demo-video/cortex-aidlc-demo.mp4).

## Path note
The documents were written on the development machine, where `cortex`, `aidlc-rig` and `cortex-next`
were sibling folders. A path such as `cortex-next\build\...` or `aidlc-rig\...` in them means the same
folder inside `handoff/` here. `%USERPROFILE%` and `<work>` stand for that machine's user folder and work folder.

## State of the build at hand-off
- **Static checks are green:** builds, host and client typecheck, about 1,750 AIDLC unit tests plus the other suites, the generator checks, and the privacy and branding grep gates. The details are in `cortex-next/build/reports/INT-handoff-a2.md`.
- **Reviews:** three rounds of an eight-lens code, architecture and UI review fixed about 400 findings. The round 3 fixes were checked by builds and unit tests only, not by a further review.
- **Live scenarios:** 12 of 19 ran on earlier trees and none was accepted; 7 never ran. See STATUS.md.
- **Secrets:** no secrets or personal configuration are included. The model key comes from the `OPENROUTER_API_KEY` environment variable at run time.
