# How the Cortex AIDLC demo video was made

This document covers the full process behind the Cortex + AIDLC demo video: the tools, the method, the settings, and how to do it again for another product. It was written from the project's own storyboards, scripts, logs and measurement reports. Where those files do not record something, this document says so or leaves it out.

Nothing in the video was filmed by hand or edited in a video editor. Every part was scripted: the screen capture, the camera moves, the motion graphics, the music, the narration and the mix. That is what makes it repeatable.

---

## 1. What the video is

### At a glance

| Item | Value |
|---|---|
| Length | 113.07 s (about 1:53), 3,392 frames |
| Picture | 1920x1080, 30 fps, H.264 High, yuv420p, BT.709 matrix, limited (TV) range (see the colour-tag note in section 6) |
| Sound | AAC stereo, 48 kHz. Mix at -14 LUFS integrated, true peak -2.0 dBTP |
| Timing grid | 49 bars of music at 104 BPM in 4/4. Every cut sits on a bar line |
| Narration | 25 lines, 202 words, an AI voice (ElevenLabs "Roger") |
| Captions | None. The voice carries the story |
| Deliverables | A full-quality copy (52 MB) and a phone copy (26 MB) |

### Structure

| Part | Bars | Edit time (s) | What the viewer sees |
|---|---|---|---|
| Title card | 1-2 | 0-4.6 | Mark, "Cortex", "Agents that show their work." |
| Opening | 3-15 | 4.6-34.6 | A request is typed and sent. The chat responds. The AIDLC pane opens by itself. Intake and Design run. The pane goes full screen. The design is approved. |
| The team at work | 16-23 | 34.6-53.1 | Agents run tasks. Task 43 fails. A click on it shows why, with the evidence. |
| The finish and gates | 24-29 | 53.1-66.9 | The last tasks close. The step gates change state in turn: Implementation, Integration, Deploy and Audit pass (green); Validation ends amber, a soft-gate warning, as the scripted run has it. "Done." |
| C++ to Rust example | 30-46 | 66.9-106.2 | Framed as "one example". Live footage of a conversion campaign, plus three motion graphics: real C++ beside Rust, the same-inputs harness catching a mismatch, and the whole conversion checked again. |
| End card | 47-49 | 106.2-113.1 | "Plans it. Builds it. Proves it." then "Cortex." on the last downbeat. |

### The look it aims for

A clean product-keynote style (the first storyboard describes the music as "the kind of bed under a Bay Area keynote demo"):

- A soft light-grey gradient canvas. The real app window floats on it with rounded corners, a hairline border and a soft shadow.
- Slow, purposeful camera moves into the real UI. No whip pans, bounces or spins.
- Motion graphics built from the product's own design tokens, so graphics and footage read as one product.
- A calm, warm narrator, like a senior engineer showing a colleague something they are proud of.
- A quiet synthesised music bed that the edit is cut to.
- Every claim matches what the product actually does and shows.

### Words used in this document

| Term | Meaning |
|---|---|
| AIDLC pane | The product's panel that shows a lifecycle run. It can be docked beside the chat or full screen. |
| Step bar | The row of nine step items along the top of the pane, from Intake to Audit. |
| Step gate | The check at the end of each step. Its dot changes colour: green for pass, amber for a soft warning, red for a fail. |
| Status card (the "Now card") | The card in the pane that says what is happening now. Both names mean the same element. |
| Mini chat | The small chat column inside the full-screen pane. |
| Take | One continuous screen recording of the real product. |
| Segment | A range of a take, rendered through the virtual camera. |
| Test instance | A separate, throwaway copy of the product's web build, reserved for one recording job. |

---

## 2. The toolchain

| Tool | What it did |
|---|---|
| The product itself (Cortex web build) | Ran on an isolated, throwaway test instance in a hidden "dev scenarios" mode that plays scripted runs with no model calls. |
| Node.js + Playwright | Drove headless Microsoft Edge to record the real UI, and to render the motion graphics and title/end card text. Playwright was loaded from the product's own web app dependencies. Anyone without a checkout of the product must install Playwright and Edge (or Chrome) themselves. |
| Microsoft Edge (headless, Playwright channel `msedge`) | Chosen so the Windows system fonts the product uses (Segoe UI Variable, Cascadia Mono) are available. |
| Chrome DevTools Protocol (CDP) | Screencast for the footage. Per-frame screenshots for the graphics. |
| ffmpeg 8.0.1 (full build) | All video and audio input/output: encoding, decoding through pipes, filters, loudness measurement (`ebur128`), the voice mastering chain, delivery encodes. |
| ffprobe | Checked formats, frame counts, colour tags and bitrates. |
| Python 3.12 + NumPy + OpenCV | The camera pass and the whole composite: crops, zooms, window chrome, crossfades, title and end cards. |
| Python + NumPy + SciPy | Synthesised the whole music bed from scratch (no samples) and ran the mix engine. |
| HTML / CSS / JavaScript | One page per motion graphic, drawn as a pure function of time. |
| ElevenLabs text-to-speech API | Generated the narration, with per-character timestamps. |
| rubberband (through ffmpeg) | Small time stretches on a few voice lines (at most 5%). |
| Claude Code Workflow scripts with Opus agents | Planned each version, captured, edited, narrated and mixed, one agent per phase. |

No non-linear editor, no stock music, no sample libraries and no screen recorder app were used.

**Versions and platform.** Python was 3.12 and ffmpeg 8.0.1. The Playwright, Edge, NumPy, SciPy and OpenCV versions were not recorded. The pipeline ran on Windows and depends on Windows-only pieces: the Segoe UI Variable and Cascadia Mono fonts, the Edge browser channel, and the `NUL` null device in the two-pass phone encode. On macOS or Linux, substitute similar fonts (and expect slightly different text metrics) and use `/dev/null`.

---

## 3. The method, in order

### 3.1 Storyboard first, on a bar grid

Every version started with a written storyboard and a narration script, before anything was captured or rendered. The storyboard held:

- a change table (each owner note, and what this version does about it);
- the cut at a glance: shot, bars, edit seconds, source take and range, what the viewer sees, the voice line;
- a shot list with camera rectangles and easing, keyed to take seconds;
- footage specs with the exact actions the recorder must perform;
- graphics specs (pixel layout and local timing);
- the music section map and sync sounds;
- honesty notes, each checked against the product docs;
- the edit's assembly constants;
- a QC list with exact timestamps to check.

Later versions list only what changes and point back to earlier sections for the look and tokens.

**The bar grid.** The tempo is 104 BPM in 4/4:

- one beat = 60/104 = 0.576923 s;
- one bar = 60/104 x 4 = 2.307692 s;
- bar n (counting from 1) starts at (n - 1) x 2.307692 s;
- 49 bars = 113.077 s.

Why 104 BPM: the first plan was 39 bars = exactly 90.0 s. The tempo was picked so a whole number of bars gives a round length. Later cuts kept the tempo and changed only the bar count: 51 bars (v2), 55 (v3), 48 (v4), then 49 (v5).

Why cut on bar lines: "so the edit breathes with the music". Music section changes land on cuts, and an edit change is always made in whole bars. When v5 removed 5 bars and added 6, everything after that point moved exactly one bar later, and none of its internal timing had to change.

The same bar constant is written into the music script, the render script and the timing script. Every cut and every music section is expressed as a bar number. Other events are in seconds: clicks, gate ticks and camera moves are measured times from the takes, and the end-card reveal times are hard-coded seconds.

### 3.2 Scripted screen capture

#### The test instance

- A separate copy of the product's web build, reserved for the job so no other process uses it at the same time.
- Started fresh each time: its throwaway data folder is wiped first. The tooling refuses to wipe any real product data or any folder it did not create.
- Started with the product's dev scenarios turned on (a start-up option of the dev build) and, for most takes, no model. With no model, the server gets a placeholder key, "so a request that is made anyway fails honestly".
- For the one take with a real model send (below), the instance was started the same way but with the model route on, the provider key supplied through an environment variable.
- Stopped and released when the recording is done.

#### Scripted scenarios instead of live model calls

The product has a hidden dev setting. With it on, a URL query parameter, `?aidlcScenario=<name>&...`, loads a scripted source that plays a pre-written run in the AIDLC pane. The scripted mode is decided from the page's query string when the pane mounts. Parameters used:

| Parameter | Effect |
|---|---|
| `aidlcScenario` | The scenario name: general, translation, finished, question |
| `speed` | Divides every step delay (clamped 0.5-4) |
| `crowd` | Adds agents (0-40). The general run used 6 |
| `at=N` | Fast-forwards N steps at load. If that lands on an approval, it holds there |
| `mode=full` | Full-screen pane mode |
| `view=map` | Opens on the map view |
| `unverified=1` | Shows the product's own "C++ to Rust full loop not live-verified" notice, because the build records no live-verified adapter. The footage shows what the product shows. |
| `units` | Number of units in the translation run. Left at its default of 214, so the detection numbers match the product docs. |
| `sel=<item>` | Opens with one item selected, for example `sel=unit:32`. Kept only as a fallback if a click failed. |

How the scripted source behaves (important for planning shots):

- The first step comes 500 ms after start, then each step after its own delay.
- A live run auto-approves 7 s after an approval step lands. So click within about 4-5 s.
- The demo loop restarts 9 s (divided by speed) after the last step. To hold an end state, the capture script halts the source on the page (it finds the source object and calls its hold method, or sets it halted and cancels its timers).

#### Browser settings

- Headless Edge, with `--hide-scrollbars` and `--force-device-scale-factor=2`. Without that flag the screencast came out at 1600x900 even with a device scale of 2 on the context.
- Viewport 1600x900 CSS px at device scale factor 2, so frames are 3200x1800. Reason: "so a 2.4x zoom still shows sharp text".
- Light colour scheme, reduced motion off.
- A fresh browser context for every take. The pane remembers full screen and column widths per profile, so one take's drag would otherwise leak into the next.
- Login: the instance's token login URL is read from its log without printing it. The session state is kept in memory only, never written to disk. Saved layout and session keys are dropped so no earlier layout carries over.

#### Frame capture

- CDP screencast, not Playwright's video and not screenshots: JPEG quality 92, up to 3200x1800, every frame, each acknowledged at once.
- Each frame is saved with its timestamp. One animation-frame nudge after start makes sure a first frame exists even on a static page.
- The screencast only sends a frame when the page repaints, so delivered rates varied from 17 to 73 fps (and one frame in 9 s on a static page).
- Re-timing to a constant 30 fps: for output frame k, use the newest captured frame at or before that time (sample and hold). Runs of the same frame are written as an ffmpeg concat list with durations.
- Encode: libx264, preset medium, `fps=30,format=yuv420p`, BT.709 tag flags, `+faststart`. Whole takes at CRF 16 (the opening take at CRF 14).
- The v2 recorder also cut per-shot clips at CRF 14 with 0.25 s of head and tail. The final edit does not use them: it reads the whole take files, plus camera-rendered segment files kept from earlier versions.
- Page errors and console errors are collected per take. Every final take recorded none.
- Frame dumps are deleted after encoding.

#### The cursor overlay

The first storyboard planned to draw the cursor in post. The recorder did the opposite, and it worked better: the cursor is drawn inside the page by an init script that follows the real mouse.

- A full-window fixed layer at the top z-index with no pointer events. It re-installs itself every 500 ms if the app removes it.
- A macOS-style arrow, an inline SVG 20x28 CSS px: white fill, dark stroke 1.5 px, two soft drop shadows, offset so the tip is the hotspot.
- A two-headed resize cursor, shown when the element under the mouse has a resize cursor.
- On press, the arrow scales to 0.9 over 90 ms.
- A click ripple: a 64 px circle, 2 px border in the product's "run blue" (#3F5BEA) at 42% opacity, scaling 0.28 to 1 and fading out over 380 ms.
- Show and hide fade over 200-300 ms. A "quiet" mode turns ripples off for clicks that happen off camera.

Because the mouse is moved with real Playwright mouse events, hover tints, tooltips and resize cursors in the product really happen. Because the cursor is baked into the frames, it scales with every camera zoom.

The same init script hides things the video must not show, with CSS only (no product file changed):

- the model selector, because it names a model maker (all takes; the opening and finish takes hide only this);
- in the C++ takes only, a "Source coverage" tile and the "Coverage" and "Model" rows, because that version measures no source coverage and the Model row names a model maker.

Each take checked that the hiding worked. In the C++ takes, the visible pane text was also scanned every 100 ms against a list of model-maker names and coverage words, and every one recorded no hits. The opening, general-run and finish takes did not run this scan; they were checked on frames.

Before recording, the opening take collapses the product's right sidebar and parks the hidden cursor low on the right of the window, away from every control.

#### The "hand": scripted, eased movement

- Glide: real mouse moves at 60 Hz. Ease = 0.65 x cubic ease-out + 0.35 x cubic ease-in-out, with a slight 5% arc. Durations 0.45-0.9 s.
- Click: wait a settle time (250 ms by default), press, hold 90 ms, release.
- Timed click: wait until a planned take second, then press. Used so clicks and ripples land on bar lines within a frame.
- Drag: press, 120 ms, glide in a straight line over 0.9 s, 80 ms, release.
- Jump: an instant move, only while the cursor is hidden.

A typical visible click:

1. While hidden, jump to a point below and left of the button.
2. Fade in over 240 ms.
3. Glide for 0.8-0.85 s.
4. Optionally hover 0.4 s.
5. Click with a 250-300 ms settle.
6. Hide 0.6 s later.
7. Jump the hidden cursor away from toolbars and map nodes, so no tooltip or hover card opens.

Typing in the opening take: every key was scheduled on the recorder clock. 80 characters over 4.5 s (about 55 ms each), plus 180 ms after the comma, with ±15 ms jitter. The cursor is hidden while typing, then reappears and glides to Send. The typed text was checked to be exact.

#### Marks and boxes: one clock for everything

Every take logs, on one clock (seconds from the start of the take file):

- named marks, such as the exact moment of each mouse-down;
- the full cursor track;
- "beats": changes to the pane's status card and tab chip, polled every 100 ms;
- the first time key text appears;
- for the finish, one mark per state change of each of the nine step-bar items;
- measured element boxes at key moments, in page CSS px.

All of this goes into a JSON file next to the takes. The edit, the music and the voice timing all read from it.

Two kinds of timing are used. Beats that depend on the scripted run's state wait on page text ("wait on text, never on the clock"). The opening take's own actions, the cursor, the typing and its clicks, are scheduled on the recorder clock at planned take seconds, so they land on bar lines.

The "load twice" trick: for the C++ takes, each URL was loaded once to open the pane, go full screen and collapse the mini chat, then loaded again. The second load boots straight into that layout, so no setup clicks are filmed.

#### Takes in the final cut

| Take | Content | Notes |
|---|---|---|
| Opening (31.5 s) | Type, send, the chat responds, the pane opens by itself, Intake and Design, Fullscreen click, Approve design click | The one take with a real model send (below) |
| General run (62.3 s) | Agents at work, Task 43 failing, the click on it and its evidence | Only three short ranges are used |
| Finish (18.7 s) | Booted at step 41 at speed 0.75, plays to Done | Shot specially for v5. Used from 0.50 s before the "5 of 6 tasks" mark (3.325 s into the take) |
| C++ to Rust (four takes, shot for v2) | Detection, units, the harness, the parked unit | All `aidlcScenario=translation&mode=full&view=map&unverified=1`. T1: speed 1 from load. T2: `at=8`, speed 1. T3: `at=8`, speed 4. T4: `at=72`, speed 1. A fifth take (T5) was shot but dropped in v4 |

The opening take is used from 1.00 s into the take. Several other takes were shot as spares or alternatives and not used.

#### The one real model send

The scripted source drives only the pane. It cannot show a reply in the main chat. So the opening ("the chat responds, then the pane opens") could not be shown honestly without a real send. The rule was: "do not draw a chat that did not happen."

- The first request text ("Build a streaming invoice export for billing, with an audit log") scored 0 on the product's auto-start scorer, so AIDLC would not start.
- The new text, "Plan and build a streaming invoice export feature for billing, with an audit log", scores 80 against a 70-point line (build request 35, planning words 25, several steps 20).
- Two dry runs on a no-model instance checked timing and framing. They showed the auto-open but the turn failed with an invalid-key error, which confirmed a real send was needed.
- For the real take, the instance was started with the model route on (provider key from an environment variable) and dev scenarios still on, and the page was loaded with `aidlcScenario=general`. So the chat is the real product on a real model, while the pane that opens by itself mounts the scripted general run.
- One real send was made, a single modest model turn. The turn was stopped with the product's "Stop generating" button, off camera, once the camera was already on the pane, and the instance was stopped about 25 s later. No second send. Dry-run files were deleted.
- Finding: the planned "AIDLC started" card is not drawn as its own row in this build. The visible signs are the AIDLC badge and the pane opening by itself, so the voice line was placed on those instead. Nothing was drawn over the conversation.

### 3.3 The camera pass

The camera is virtual. Each raw take is 3200x1800 and the camera crops and zooms into it in Python.

#### The camera model

- A camera rectangle is `(x, y, w)` in page CSS px, always 16:9 (h = w x 9/16). Scale is 1920 / w output px per page px.
- At rest, the whole app window is shown at 0.94 scale: 1504x846 at (208, 44) on the 1920x1080 frame, with canvas around it.
- A "drop" rest framing sits 20 px lower, so the window rises into place as the title lifts out.

#### Window chrome (drawn only when the page does not fill the frame)

- Canvas: a vertical gradient from #F7F9FB (top) to #E8ECF1 (bottom), plus ±0.6 levels of seeded per-pixel noise (it acts as dither against banding).
- Shadow: two Gaussian layers in colour #17202B. Layer 1: offset 30, sigma 40, alpha 0.14. Layer 2: offset 4, sigma 7, alpha 0.06 (all divided by 0.94, so they are exact at rest).
- Rounded corners: 14 output px at rest, with an analytic pixel-area mask so the corners are antialiased.
- A hairline border, 0.5 px, #17202B at alpha 0.11.

#### Warping

1. Crop the visible part of the raw frame with 4 px padding.
2. If the downscale is strong (below 0.85 output px per raw px), pre-shrink with area interpolation.
3. Warp with bicubic interpolation and half-pixel centre corrections.
4. Round to 8-bit once per frame (+0.5, then clip).

#### Moves and easing

Each move is `(start, end, target rect, kind)`, keyed in take seconds. Between moves the camera holds.

| Kind | How it moves | Why |
|---|---|---|
| default | Centre moves linearly with cubic ease-in-out; width interpolated in log space | Log width makes zoom speed feel constant |
| zoom | Pure zoom about the one point that keeps its place in both rects | "Nothing in frame drifts sideways while the scale changes" |
| pull | The top-left corner moves on the curve `1-(1-x^1.3)^4` (soft start, then it reaches the message as it lands). The width moves in log space on 0.5 x cubic ease-in-out + 0.5 x cubic ease-out, so it trails the corner | On the send, the frame's top follows the message up as it lands |
| zoom-soft | Pure zoom on 0.5 x cubic ease-in-out + 0.5 x cubic ease-out | Planned for the Fullscreen moment, replaced there by zoom-out |
| zoom-out | Pure zoom with cubic ease-out | Full speed on the first frame (it answers the click), then a soft landing |

A "creep" (a long, small zoom so the frame never sits fully static) is not a separate kind. It is an ordinary zoom: the card creep is a zoom about 1.5% tighter over 4.35 s.

Rules from the first storyboard: moves of 1.2-2.2 s, never two at once, holds of at least 1.0 s, never past 2.6x zoom.

Why zoom-out on the Fullscreen moment: a softer start "held a cropped strip of the new layout for about 0.5 s on frames; ease-out has it mostly whole within 0.4 s and still lands softly".

#### Framings in the final cut (page CSS px)

| Name | Rect (x, y, w) | Holds |
|---|---|---|
| Send | 470, 245, 940 | The typed line from its first letter to Send |
| Wide | 280, 0, 1320 | The chat column and the pane |
| Pane | 880, 0, 720 | The docked pane exactly |
| Dock top-right | 888, 0, 712 | The docked pane, flush with the frame's top and right |
| Full-screen whole | -24, -13.5, 1648 | The whole full-screen pane with a thin canvas margin |
| Card | 520, 0, 1080 | The step bar and the whole approval card |
| Card creep | 536, 0, 1064 | 1.5% closer about the top-right corner |
| Gates wide | 520, 0, 1080 | Step bar, counters, status card, map nodes |
| Gates right | 888, 46, 712 | Validation to Audit, counters, status card |

The moves into and out of full screen are pure zooms about the top-right corner, where the Fullscreen button sits.

**Move lists in the final cut** (take seconds; kind is default unless named):

| Take | Moves |
|---|---|
| Opening | 1.0-2.0 to rest; 2.1-4.1 to (386, 150, 1100); 6.0-7.6 to (470, 295, 700); 10.7-12.0 to Send; 12.40-13.85 to Wide (pull); 15.55-16.65 to Pane (zoom); 16.70-18.60 to Dock top-right; 19.70-21.10 to Full-screen whole (zoom-out); 25.45-26.85 to Card (zoom); 26.90-31.25 to Card creep (zoom) |
| Finish (I = the in-point, 3.325 s) | I+2.60 to I+4.00 to Gates wide (zoom); I+5.90 to I+9.90 to Gates right (zoom); I+11.45 to I+12.85 back to Full-screen whole (zoom) |

**The edge rule.** No camera edge may cut a label, text line, card or ring. Each edge should clear the nearest measured box by at least 8 page px. This was checked against the boxes the capture logged, and it caught two storyboard rects in v5:

- The card framing in the storyboard, (600, 0, 1000), had its bottom edge exactly touching the "Design approval requested" row, and the planned creep rect (616, 0, 984) cut through the middle of it. Both were widened: the card to (520, 0, 1080), the creep to (536, 0, 1064).
- The gates framing moved from (900, 44, 700) to (888, 46, 712), because its left edge sat only 3-7 px left of the Validation label, under the 8 px clearance. The new left edge sits in the gap between two labels.

One exception was accepted: the bottom edge of the Gates right framing still crosses the Recent list rows. No height keeps it clear of them, because those rows move as entries arrive.

#### Frame repairs

- When the pane switches to full screen, the product draws two in-between frames with the docked layout stretched to full width. The edit replaces both with the last clean docked frame.
- In one reused range, the cursor fades in toward a beat that was later cut. The edit holds a clean frame from just before that to the end of the segment.
- An off-camera reset click in another take sets a hard end point for any segment from it.

### 3.4 Motion graphics

#### Architecture

- One HTML page per graphic, sharing one stylesheet (the product pane's own design tokens) and one small helper library.
- Every page exposes `window.render(t)` and draws the exact state at local time t. "No timers, no CSS transitions." Nothing uses animation frames, timeouts or CSS animations. This makes every frame deterministic.
- The page is fixed at 1920x1080 CSS px, so the 1080p frame is the coordinate system.
- Slow push-ins are a scale on a stage element about the frame centre.
- The helper library has a true CSS cubic-bezier solver (Newton steps with a bisection fallback), the pane's own ease `cubic-bezier(.2,.8,.2,1)`, the camera's cubic ease-in-out, and a standard entrance (fade plus a 14 px rise over 0.36 s).

#### The renderer

- Headless Edge, offline, with `--font-render-hinting=none` and `--disable-lcd-text`, so text is greyscale-antialiased with no colour fringes when scaled.
- Viewport 1920x1080 at device scale 2, so each frame is captured at 3840x2160.
- It waits for fonts to load and logs a font check. A page error sets a non-zero exit code, but the frames still render and encode, so check the exit code and the log.
- For each frame: call `render(t)`, take a CDP PNG screenshot, and pipe it straight to ffmpeg. Nothing is written to disk.
- Downscale with Lanczos to 1920x1080, convert to BT.709 limited range.
- Encode: libx264, preset slow, CRF 12, `-tune animation`, BT.709 colour flags passed, `+faststart`. These are near-lossless intermediates.
- Motion blur by subframes: N subframes per frame, spread over the frame interval and centred on the frame time (a 360-degree shutter), then averaged with ffmpeg's `tmix`. M2 used 4, M4 used 2. M3 used its own velocity-based blur instead.
- Each graphic is rendered from local -0.25 s to its length plus about 0.25 s, as handles for the centred crossfades.
- A still mode renders only chosen times to PNG, for layout checks before rendering video.
- Each render writes a sidecar JSON with its frame count, its timing, and any metadata the page exports. The music reads that metadata.

#### Design rules

- Colours, radii, shadows and the ease are copied from the product's tokens. Ink #17202B, secondary ink #4A5767, run blue #3F5BEA, ok green #1E8A62, amber #A9680A, red #C5344E.
- Fonts: Segoe UI Variable Display for titles (weight 600, slight negative letter spacing), Segoe UI Variable Text for body, Cascadia Mono for code with ligatures off. Counting numbers use tabular figures so digits do not jitter.
- Cards: white, 20 px radius, a three-layer soft shadow.
- The same canvas gradient as the footage, so crossfades between graphics and footage are invisible. A faint dither layer, from a seeded linear congruential generator in the helper library, stops the gradient banding after 8-bit encoding. (The footage canvas uses NumPy noise with seed 7.)
- Elements enter with a 12-16 px rise and a fade over 300-400 ms. "No bounces, no spins, no whip pans." Push-ins are tiny: 1.00 to 1.02-1.03.
- Size: body text at least 22 px and code at least 21 px on the 1920 frame. "A label must be readable on a phone."
- Content: no model-maker names, no control the product does not have, sentence case, and from v3 on the word "app" appears nowhere.

#### The three graphics in the final cut

**M2, "Real C++ and the same logic in Rust" (2 bars).** Real C++ from json11 (lines 328-336 of json11.cpp), an open-source library under the MIT licence (credited on the card), beside a 7-line Rust version labelled "Illustration". The Rust types in one line every 0.35 s. Each C++ line lights up as its Rust counterpart is written. At the end, the two C++ buffer lines Rust does not need dim to 38%. Both versions were compiled (g++ and rustc) and run over all 256 byte values, and the outputs were identical.

**M3, "Same inputs, same answers" (2 bars).** Answers from the C++ original and the Rust build stream past, matching. The scroll speed curve was solved numerically so exactly 217 rows pass and row #217 lands at 2.65 s (peak about 238 rows/s). The row values are illustrative, except row 217, which is the scripted run's real mismatch (`-0.0` against `0.0`). The product's exact message, "Not equivalent: input 217, expected -0.0, got 0.0", types in, the Compare step turns red, and an arrow draws back to Translate: "Retrying with the mismatch attached". The blur is vertical only and scaled to the scroll speed, so slow rows stay sharp.

**M4, "The whole conversion, checked again" (3 bars).** A checklist ticks green row by row: whole build, every unit check run again, whole program compared end to end ("2,400 of 2,400 outputs identical"), the validation gate. Rows also name "213 units" and "All 7 modules". A result tile shows "213 of 214 units are in Rust", with the one unit that stays C++ (`simplify::douglas_peucker_rec`) and the product's own reason, "Recursion depth differs on 3 inputs". A footer says this is one example and names the other campaign kinds. It ends with its own dip to canvas before the end card. Every number is the scripted run's own.

Two other graphics (design approval with a pixel-measured match cut into the real card, and a per-unit loop) were built for earlier versions and cut in v4 as repeats of beats the footage already shows.

### 3.5 The composite

One Python pass builds every output frame.

- **Segments.** Each take segment is camera-rendered on its own first, in parallel (up to 4 processes), into near-lossless intermediates: libx264, yuv444p, CRF 8, preset fast. A segment whose source range and camera did not change is reused from the earlier version and not re-rendered. v5 re-rendered only the new opening and the new finish.
- **Handles.** Every segment gets 0.25 s extra on each side.
- **Crossfades.** 0.5 s, centred on the bar-line cut, with cubic ease-in-out on the blend. Two exceptions: a 12-frame fade into a C++ take segment that ends on the bar-33 cut (73.846 s), because that take had too little head; and M4's own dip to canvas at 105.69-106.02 s, just before the end card.
- **Fade in.** The video comes up from black over the first 0.6 s.
- **Readers and writer.** ffmpeg decodes each source to raw RGB through a pipe (raw takes as full range, rendered segments as limited range, BT.709, bicubic with accurate rounding). The output is piped to ffmpeg for encoding.
- **Final picture encode.** libx264, CRF 16, preset slow, High profile, yuv420p, BT.709 matrix, limited range, `-g 60 -bf 2`, `+faststart`. The picture has no audio; the sound is mixed separately.

Harmless "Broken pipe" messages appear in the log when a finished reader is closed early.

#### Title card (first 2 bars)

- Text and logo are rendered once as transparent PNG layers by headless Edge (offline, device scale 1), with the same fonts as the product. The mark is an 84 px inline SVG logo. The name is #17202B and the lines are #4A5767 (secondary ink).
- The mark scales 0.96 to 1.00 with ease-out over 0.4-1.6 s and fades in over 0.4-1.2 s.
- "Cortex" (124 px, weight 600) comes in at 0.9 s, the line "Agents that show their work." (42 px) at 1.6 s. Each fades in and rises 8 px over 0.6 s.
- Over the last 0.7 s everything lifts 12 px and fades out, as the opening take crossfades in and the window rises.

#### End card (last 3 bars)

- Starts on a clean canvas after M4's dip.
- "Plans it. Builds it. Proves it." (46 px, "Proves it." in run blue) appears one word group at a time, at 107.028, 108.098 and 109.208 s, keyed to the voice line's own timing. It sits alone, centred at y = 540.
- The line then eases down to its final place over 0.38 s (110.408-110.788 s), starting 0.36 s before "Cortex.", so it has settled as the name arrives.
- On the bar-49 downbeat (110.769 s), the voice says "Cortex." and a bell rings in the music. The mark fades in over 10 frames (0.33 s) from 110.718 s, just before the downbeat, and scales 0.96 to 1.00 over 1.2 s, as on the title card. The name fades in and rises 8 px over 0.35 s from 110.769 s. (These fades are quicker than the title card's.)
- The last 0.4 s fades to the canvas, not to black.

Rule: if the voice line before "Cortex." moves, the end-card reveal times in the render script must be updated and the final pass re-run.

### 3.6 Music

The whole bed is synthesised in Python with NumPy and SciPy. "No samples, no downloads." The random generator is seeded, so every render is bit-for-bit the same.

#### Harmony

D major, two bars per chord in the base cycle D - Bm - G - A, with rich voicings (Dmaj9, Bm11, Gmaj9, A13sus) and a resolve on Dmaj9 add6. The dominant (A) is held across the Done card so the next section lands on D.

#### Layers (each rendered as its own stem)

| Layer | Design | Where |
|---|---|---|
| Pad | 5 detuned voices per chord tone (±6 cents), saw + sine, low-pass about 1.8 kHz with a slow 0.07 Hz sweep, 1.2 s attack, 2.5 s release | All bars |
| Pluck pulse | Sine plucks in 8ths on the chord tones, panned left and right | Bars 5-46. Its filter opens on the Send click, "so the reply reads as something starting" |
| Sub + felt kick | Root sine per bar; soft kick gliding 55 to 42 Hz | Sub bars 16-46. Kick bars 16-43: on 1 and 3, then four on the floor in the example |
| Hats | Short high-passed noise in 16ths | Bars 20-43 |
| Arpeggio | 16ths, filter opening from 500 Hz to 6 kHz at the peak | The example, bars 30-46 |
| Swells | Pink noise ramps over 2 beats | Into the example and into the resolve |
| Reverb | Synthetic 3.5 s impulse response, FFT convolution, different wet amounts per layer | All but the low end |

Rule from the first storyboard: "no drops, no vocals and no risers louder than the pads ... No snare roll."

Stems are mixed afterwards, so levels can be fixed without re-synthesising.

#### The exact recipe (to rebuild the same bed)

- Random seed 1017 (NumPy's default generator).
- Chord voicings as MIDI notes (root / pad tones): D 38 / 50 57 61 64 66 (Dmaj9); Bm 35 / 47 54 57 62 64 (Bm11); G 31 / 43 50 54 57 59 (Gmaj9); A 33 / 45 52 55 59 62 66 (A13sus); resolve 38 / 50 57 59 61 64 66 (Dmaj9 add6).
- Stem gains: pad 1.0, pulse 1.2, low end 0.4, hats 3.0, arpeggio 8.0, swells 4.0.
- Reverb wet per stem: pad 0.30, pulse 0.25, hats 0.12, arpeggio 0.22, swells 0.2. The low end stays dry.
- The pad ducks -2.2 dB on every kick (a sidechain-style dip with a 130 ms decay).
- A 1 s fade-in at the start, and the bed's own 1.5 s fade-out at the end.

#### Section map

| Bars | Music |
|---|---|
| 1-4 | Pad only |
| 5-15 | Pulse enters; opens on the Send downbeat |
| 16-29 | Sub and kick ("the team"), hats from bar 20, no new layer through the finish |
| 30-39 | The example: arpeggio in, kick four on the floor, filter opening |
| 40-41 | The peak: music at full level. The voice is clear of it after its first second |
| 42-43 | Ease off |
| 44-46 | Landing under M4: kick and hats drop out |
| 47 | Resolve on the downbeat |
| 49 | A bell on "Cortex." |

#### Levelling and mastering the bed

- The layers alone left the shape too flat ("the breath before the lift came out louder than the lift"). So each section is set to a target RMS with short ramps at the boundaries, from -21.5 dBFS (pad only) to -15.5 (the peak). The lift jumps on the downbeat.
- Loudness is measured with ffmpeg `ebur128`, and a gain is applied to reach -16 LUFS integrated, which the voice mix expects.
- A custom look-ahead limiter (ceiling -2.4 dBFS, 5 ms look-ahead, 120 ms release) keeps true peak under -1.5 dBTP.
- Measured: -16.1 LUFS, LRA 5.0 LU, true peak -2.0 dBTP.

#### Sync sounds

Added after the bed is mastered, each at an absolute peak level, at measured picture times:

| Sound | When | Peak |
|---|---|---|
| UI click | Each of the seven clicks the viewer sees (composer, Send, Fullscreen, Approve design, Task 43, Why, a unit cell), at the measured mouse-down time. The Approve click is placed 5 ms early under the bell | -26 dBFS |
| Bell (A5) | The Approve design click | -20 dBFS |
| Gate ticks | The first frame where each step dot changes colour in the finish | -32 dBFS |
| Row ticks | Each row in M3, read from the graphic's own metadata; ticks closer than 45 ms are skipped so fast rows "blur into a light rattle, not a buzz" | -34 dBFS |
| Mismatch thud | When row 217 lands in M3 | -24 dBFS |
| Check ticks | Each M4 checklist row, from the graphic's metadata | -30 dBFS |
| End bell (F#5) | The bar-49 downbeat, "Cortex." | -18 dBFS |

Clicks that happen off camera get no sound. The music script writes a report with every event's target and measured peak.

How the sync sounds are made:

- Click: band-passed noise (1.5-6 kHz) plus a short 2.4 kHz sine.
- Check ticks and gate ticks: the same click pitched a fifth up (all frequencies x 1.5).
- Row ticks: noise band-passed to 2.5-9 kHz.
- Thud: a sine gliding from 76 Hz down to 46 Hz.
- Bells: a sine plus partials at 2x and 3.5x the pitch.
- All sync sounds go through the same reverb at 30% wet, with the level compensated so the dry hit still peaks at its target.

**Re-render dependency.** The gate-tick times are hard-coded in the music script from frame numbers of the finish take (source frame + 1492 = edit frame), and the end-card reveal times are hard-coded in the render script. If the finish take's in-point or the placement of the line before "Cortex." changes, edit both scripts and re-run them.

### 3.7 Narration

#### Casting

**Round 1.** Eight voices read the same two test lines, on model `eleven_multilingual_v2` with stability 0.5, similarity boost 0.8, style 0.15 and speaker boost on. The account tier used refused 192 kbps MP3 output, so all takes were 128 kbps MP3. They were measured, not just listened to:

- pitch with a home-made autocorrelation tracker (validated on a synthetic 100 Hz tone);
- pitch spread in semitones (steadiness);
- words per second from the API's timestamps;
- loudness with `ebur128`;
- silence before and after, and the noise floor after the last word.

Free preview clips were measured before spending any characters. A deep, very steady "narrator" voice won on the numbers.

**The owner rejected it.** A 76 Hz, very flat, slow, heavy narrator reads as a movie trailer, not as a person showing you a tool.

**Round 2 brief.** "A warm, natural product-demo read, the voice of a senior engineer showing a colleague something they are proud of."

- Mid register: about 95-130 Hz male or 170-220 Hz female, "never deep narrator".
- 3-4.5 semitones of pitch movement per line.
- "A smile in the voice", no announcer emphasis, no upspeak, sentences land down.
- About 2.3 words/s with pauses.
- A clean studio read with no room tone.

**Round 2.** Ten finalists read the same three real video lines. Each was mastered like a finished voice-over, and they were joined into one reel for the owner. The agent noted plainly that it cannot hear audio, so the owner's ears should beat its ranking. Tuning findings on the hardest line:

- Delivery tags (like "warm, calm, confident") made the read faster and noisier, so they were dropped.
- Stability 0.35 was faster and jumpier. Stability 0.65 was the calmest, with the fewest pitch breaks and the cleanest noise floor.
- An older model tried on three voices was worse on all three.
- Voices with audible room tone were screened out on one line.

**The pick.** The owner chose Roger, a premade ElevenLabs voice ("Laid-Back, Casual, Resonant"), voice id `CwhRBWXzGAHq8TQ4Fs17`, model `eleven_v4`, stability 0.65, similarity boost 0.75. These are the settings of the sample the owner picked, and every line uses them. Some retakes also set the API's `speed` voice setting a little above normal (1.05 in v3, 1.08-1.10 in v4 and v5) to fit a tight window.

#### Script rules

- Every claim paraphrases the product's own docs or on-screen text. A source table ties each line to its source.
- Never said or shown: the word "app", any model maker, "proven", "guaranteed", "automatically correct" or other hype, anything about how converted code looks or its speed, memory or coverage, and any language pair the product does not support.
- No numbers spoken. Counts like 213 of 214 stay on screen.
- Pronunciation: "A-I-D-L-C" letter by letter, "C plus plus" written that way.
- Terms are defined once, early and plainly, for a newcomer. "Cortex starts A-I-D-L-C: an A-I development lifecycle." "Each step has a gate: a check it must pass before the work moves on." The Done moment pays this off in the same words.
- The C++ to Rust part is framed as one example: it opens "Here's one example of what A-I-D-L-C can do." and closes "That's just one example."
- No voice over the title card. Silences are left for the music between beats.
- The last word of the video is "Cortex.", said as a settled, closing fall.
- New lines are written for the chosen voice's measured pace (about 2.7-2.9 words/s, a little slower through a list).

#### Generating the lines

- Endpoint: `POST /v1/text-to-speech/{voice_id}/with-timestamps`. It returns audio plus per-character start and end times. It was called from a small Python wrapper. The key is read from a file inside the script and sent only in the request header, never printed or logged.
- Output: 128 kbps MP3, converted at once to 48 kHz WAV. (A test during casting showed lossless 48 kHz PCM/WAV output works, but it was not used for the lines. That is a free quality gain for next time.)
- Spelling trick: the text sent to the API writes "AIDLC" and "AI" as all-caps words, so the letters are read as one run instead of five separate beats.
- **Paragraphs, not single lines (from v4 on).** v3 recorded every line on its own. From v4, new lines are generated as one running paragraph, with the line before them sent as a lead-in (and sometimes the next line as a trail), "so the energy matches". The lead-in and trail are thrown away. Reason: "lines made one by one sound like separate announcements".
- Cutting: word times come from the API's timestamps. Each cut is made at the quietest 5 ms in the pause. A check asserts the script's word count equals the aligned word count. A "squeeze" can shorten a pause by cutting at its quietest middle with an 8 ms crossfade, leaving speech untouched.
- Fitting: if a line is too long, re-record once with a tighter read rather than stretch it. A retake may raise the `speed` setting slightly, or change punctuation (one retake turned the colon after "AIDLC" into a comma). Time stretch (rubberband, formant preserved) is allowed only within 0.95-1.05, and is asserted in code. In the final cut, four lines are stretched by 1.8-3.6%; the rest are not stretched.
- Reuse: lines whose text did not change are copied from the previous version's masters, never re-generated. v5 had 23 reused lines and 2 new ones. Of the 25 final lines, 17 are single-line takes from v3; only 8 come from paragraph recordings (6 from v4, 2 from v5).
- Every request is logged with its character count. About 7,800 characters were used across the whole project, including both casting rounds. Money cost was not recorded.

#### Mastering each line

The chain built for the round-2 samples was reused for every line, with fixed common gains so all lines keep the same relative level:

1. Pad the cut line to 0.30 s before the first sound and 0.70 s after the last (as the casting sample was cut). This happens before the filter chain.
2. Optional stretch (rubberband, formant preserved). It is the first filter.
3. Pre-gain +3.3 dB.
4. High-pass at 70 Hz, 4 poles (24 dB/oct).
5. Noise reduction only for noisy voices (not used on Roger).
6. EQ: -1.5 dB at 250 Hz (mud), +2 dB at 3.8 kHz (presence).
7. De-esser at 0.55, one step up (0.65) when measured sibilance is high. In v3 the de-ess value was picked by hand per line; from v4 the step-up is automatic.
8. Compressor: -18 dB threshold, 2.5:1, 6 ms attack, 120 ms release, 6 dB knee, RMS detection (about 3 dB of gain reduction).
9. High-pass at 40 Hz (DC blocker).
10. Common gain +8.4 dB, then a limiter at -2.4 dBFS (1 ms attack, 60 ms release) run at 192 kHz (4x oversampled), back to 48 kHz.
11. No reverb.
12. Final trim, after the limiter: cut to 40 ms before the first sound and 60 ms after the last, with a 6 ms fade-in and a 40 ms squared fade-out. Written as 24-bit 48 kHz WAV.

Loudness targets were reached by measuring with `ebur128` and applying explicit gain, never with `loudnorm`. Final lines measured -15.2 to -18.3 LUFS each. True peak is -2.4 dBTP on 24 lines and -2.7 dBTP on the short last line, "Cortex." (which is also the -18.3 LUFS one).

#### Timing to the picture

A timing script, run in the edit phase after the music and before any narration is recorded, reads the take marks, the cursor-down times, the frame-measured gate changes, the graphics metadata and the music report, and writes one timing JSON. The narration is then fitted to its windows. It holds, per line: start, window, target length, words and text. A window ends before the next click, bell, cut or line. Picture cues are measured, not taken from storyboard targets.

Examples of what is locked:

- "a check it must pass" as the Approval step lights;
- the line before the Approve click ends before the click and bell;
- "Every step passes its gate" as Integration turns green, "final audit" as Audit turns green and the Done card appears;
- the line before the mismatch ends before the thud;
- "Cortex." has its first sound exactly on the bar-49 downbeat.

The music peak starts at bar 40 (90.0 s). The line before it runs about 1 s into bar 40 (speech ends at about 90.99 s), and then there is no voice from 90.99 to 95.71 s, with the music at full level from 91.06 to 95.66 s. Other gaps are left for the music after key beats.

### 3.8 Mix and mastering

**Voice stem.**

- Each line is placed sample-accurately at its start.
- Checks asserted in code: no overlaps, every line inside its window, and no line crossing a picture cut (four lines cross a cut on purpose, inside their own shot).
- High-pass at 60 Hz, 2 poles.
- Each line is level-matched to the median line by K-weighted gated loudness (BS.1770 filters written in code), then the stem is set to -16 LUFS with a peak guard (ffmpeg `alimiter`, limit 0.708, about -3 dBFS, 2 ms attack, 40 ms release).
- Result: -16.0 LUFS, -2.4 dBTP.

**Music duck.**

- -9 dB under speech by default. -11 dB under the line right after the music peak. Only -6 dB under "Cortex.", so the bell rings with the name.
- 300 ms raised-cosine attack starting 250 ms before the first sound; 600 ms release after the last.
- Gaps under 1.2 s hold the duck. Gaps of 1.2-1.6 s rise to -4 dB. Gaps of 1.6 s or more return to full level. (The code also defines a "near" level of -2 dB, but its threshold is also 1.6 s, so it is never used.)
- Three named "let the music up" gaps always return to full: 51.63-53.4, 56.4-58.1 and 65.93-67.23 s. The end-card tail after the last line is released to full as well.
- Measured: the music drops exactly 9.0 dB under each line (11.0 and 6.0 for the two exceptions). The voice sits 9-16 dB over the music per line.

**Master.**

- A 1 s fade in on everything. A 2 s fade out on the music only, so "Cortex." lands at full level while the music fades with the picture.
- Gain to -14 LUFS, then a limiter (ffmpeg `alimiter`, limit 0.79, about -2.05 dBFS, 1.5 ms attack, 60 ms release), iterated up to 3 times until within ±0.15 LU and true peak under -1.0 dBTP.
- Result: -14.0 LUFS integrated, -2.0 dBTP true peak, LRA 2.9.
- The mix length is set from the picture's frame count (3,392 / 30), so the two match exactly.

### 3.9 Delivery encodes

| Copy | Video | Audio | Size |
|---|---|---|---|
| Full | Stream-copied from the silent composite (CRF 16, about 3.4 Mb/s) | AAC 256k, 48 kHz | 52.0 MB |
| Phone | Two-pass libx264, preset slow, High, 1700k average, 3000k maxrate, 6000k buffer, BT.709 flags | AAC 160k, 48 kHz | 26.3 MB (target about 26 MB, limit 28 MB) |

Both use `+faststart` and `-shortest`. The two-pass logs are deleted afterwards.

**Colour tags.** ffprobe on both delivered files reports the BT.709 matrix and limited (TV) range, but "unknown" colour primaries and transfer, even though the primaries and transfer flags were passed. The same is true of the graphics, the segments and the silent composite. Players treat untagged HD video as BT.709, so it looks right, but to tag it fully, check the result with ffprobe and fix the flags (for example, pass them as x264 options, or set them in a final stream-copy step).

---

## 4. How the AI agents were orchestrated, and how quality was checked

### The workflow

Versions 3, 4 and 5 each ran as one Claude Code Workflow script. How v1 and v2 were orchestrated is not recorded.

- One Opus agent per phase (high effort), run in sequence.
- Phases: Plan or Script, Capture (or Motion graphics in v3), Edit, Narration, Mix.
- Each agent returns a small JSON result: the files it made and a summary. Only some hand-offs pass a shortened summary on: in v3, Motion graphics to Edit and Narration to Mix; in v4, Capture to Edit and Narration to Mix; in v5, Capture to Edit only. The Plan/Script summary is never passed on; later agents read the storyboard and script files instead.
- Every agent got the same base prompt: the project context, the latest owner notes ("do all of them"; a numbered list in v4 and v5), the earlier standing rules (no captions, no "app", the one-example framing, and from v4 the voice settings and the ending), the truth limits, and tool rules ("check your output on extracted frames and, for audio, with numbers"; do not edit the product's own files).
- Only the Narration agent's prompt added the rule for handling the voice key and a character budget for the voice API.

| Agent | What it did |
|---|---|
| Plan / Script | Wrote the storyboard and narration script. Marked each line and shot as reused or new. In v4 it read the product source to find what the UI actually shows after a send. In v5 it first watched the previous cut by frames at the moments the owner flagged. |
| Capture | Reserved, started, used and released the test instance. Recorded the takes, checked every clip on frames, and re-recorded until right. Allowed at most 2 real model sends in v4 (used 1), none in v5. |
| Motion graphics | Built or re-rendered graphics in the existing pipeline, checking stills before returning. |
| Edit | Rendered the silent picture, then re-fitted the music to it, then wrote the timing file from both. |
| Narration | In v3, recorded every line. In v4 and v5, recorded only new lines and reused the masters for unchanged ones. Budgets: 2,500 characters (v3), 1,800 (v4), 800 (v5). |
| Mix | Mixed to the fixed targets and rendered both copies, then checked them. |

There was no separate QC agent. Each agent verified its own output and wrote its measurements back into the files it produced (QC notes in the take JSON, loudness reports, line reports). Downstream agents acted on upstream findings. For example, the capture agent's measured boxes showed two framings touching, cutting or crowding text, and the edit agent moved those rects.

**Hand-offs when something does not fit.** In v4, one line ran 4.25 s for a 3.86 s window even after a tighter retake. The narration agent did not force it. It wrote a timing request into its report, proposing new start times for three lines. The mix agent applied the moves and recorded why.

### Frame checks

The two lists below are the checks the prompts and storyboards required. Not every item is recorded as done in every version; where a check comes only from earlier versions, it says so.

- Every storyboard ends with a QC list of exact timestamps: every cut ±0.5 s, every click, the middle of every graphic, and the owner-flagged moments at close spacing (in v5, every 0.05-0.15 s around the full-screen switch).
- The edit agent pulled frames every 2-3 s generally, and every 0.5 s through the sensitive opening in v5.
- No static hold over about 2.5 s in the C++ part.
- Checks include: no model-maker name anywhere, no coverage figure, no "app", "Illustration" readable on M2, counters correct, no stretched or strip-cropped frame, the name fully in by its time.
- Contact sheets and zoom crops of clicks and transitions were made for review.
- The main session pulled a few extra spot-check frames around the owner's notes after v4 and v5.

### Loudness and timing checks

- `ebur128` integrated loudness, true peak and LRA on every line, stem and mix.
- Each line's speech span against its window, from the timestamps and the audio envelope.
- Each sync sound's measured peak against its target.
- Total length checked to ±0.05 s (in the v2 and v3 QC lists only; in v5 the mix length is set from the picture's frame count instead).

### Owner review

The owner watched each finished version before the final strict check. Every mix phase rendered a full copy and a phone copy under 28 MB for that viewing. Whether a final strict check was run after v5 is not recorded.

### Iteration rounds

| Version | Length | What changed, and why |
|---|---|---|
| v1 | 91.9 s | First cut with on-screen caption pills (sentence case, 7 words or fewer). Then the owner asked for an AI narrator instead of captions, and a voice cut followed. |
| Recast | | The owner "did not like the narrator voice at all". Two casting rounds; Roger chosen. |
| v2 | 117.7 s (planned) | New warm voice. C++ to Rust explained properly with five new takes and motion graphics. "Not static": no shot in the C++ part holds still. Whether v2 was rendered in full is not recorded. |
| v3 | 126.9 s | Owner: make it "more of a full app conversion thing", showing that each unit is tested. The C++ part became a whole-codebase conversion, framed as one example. New M4 graphic. The word "app" removed everywhere. |
| v4 | 110.8 s | Owner: C++ part too long. It was cut 35% (60 s to 39 s) by dropping repeated beats. New continuous opening with the one real send. AIDLC and gates defined plainly for newcomers. Ends on "Cortex." on the last downbeat. |
| v5 | 113.1 s | Owner: the full-screen framing looked odd. Frames showed the camera held the old framing for 0.2 s, panned to a rect that cut columns, then jumped. Fixed with corner-anchored pure zooms, an ease-out zoom and the two-frame repair. The timeline beat was removed. A longer finish was shot so each gate visibly passes, with two new lines. The model's reasoning row in the opening chat was kept as it is, at the owner's request. |

---

## 5. Replicate it: a step-by-step checklist

### Plan

1. Write the storyboard and script before recording anything. Include a change table, a cut list in bars, a shot list with camera rects, footage specs, graphics specs, the music map, honesty notes and a QC list.
2. Pick a tempo whose bar fits your target length in whole bars. 104 BPM gives a 2.307692 s bar. Put the same bar constant in every script.
3. Write narration at about 2.3-2.9 words/s, leaving silences for the music. Give each line a window that ends before the next click, bell, cut or line.
4. Write the honesty rules down: claims only from the product docs, no vendor names you must not show, no hype words.

### Capture

5. Run the product on a throwaway, isolated instance in a scripted demo mode, with no live model if possible.
6. Use headless Edge (or Chrome) at a 1600x900 viewport, device scale 2, with `--force-device-scale-factor=2` and `--hide-scrollbars`. Light theme. A fresh context per take.
7. Install the cursor overlay and any hide-styles with an init script. Move the mouse with real, eased mouse events.
8. Set the layout before recording (load twice, or do setup off camera with a hidden, quiet cursor).
9. Record with the CDP screencast (JPEG q92, 3200x1800). Wait on page text for beats that depend on the product's state; schedule your own cursor actions on the recorder clock. Log marks, beats, the cursor track and element boxes on one clock.
10. Halt the scripted source at the end state so it does not loop on camera.
11. Re-time to a constant 30 fps by sample and hold. Encode x264 CRF 14-16. Delete the frame dumps.
12. Check frames: clicks and ripples, toasts, hidden names, labels cut at edges. Re-shoot with a different start step or speed if needed.
13. If you need a real model response on screen, test the request against the product's trigger logic first, do dry runs without a model, then make one bounded real send and stop it as soon as the shot is safe.

### Camera and composite

14. Treat each take as a 3200x1800 plate. Define 16:9 camera rects in page px. Use log-width interpolation, pure zooms about a fixed point, and cubic eases. Moves 1.2-2.2 s, never two at once, holds of at least 1 s, at most 2.6x.
15. Check every rect edge against the measured boxes with at least 8 px of clearance.
16. Draw the window chrome at rest: 0.94 scale, 14 px corners, hairline border, two-layer shadow on a dithered gradient canvas.
17. Render segments in parallel into near-lossless intermediates (yuv444p, CRF 8). Reuse unchanged segments across versions.
18. Composite in one pass: 0.5 s crossfades centred on bar lines, 0.25 s handles, title and end cards from transparent PNG layers. Encode CRF 16, preset slow, BT.709. Check the colour tags with ffprobe.

### Graphics

19. Build each graphic as an HTML page with a pure `render(t)` function and the product's own tokens and fonts.
20. Render at device scale 2, Lanczos down to 1080p, CRF 12 `-tune animation`, with optional subframe motion blur. Render handles of 0.25 s on each side.
21. Check layout with stills before rendering video. Export any internal timings as metadata for the music.

### Music (after the silent picture exists)

22. Synthesise stems with a seeded generator: pad, pulse, low end, hats, arpeggio, swells, shared reverb.
23. Level each section to a target RMS, measure with `ebur128`, gain to -16 LUFS, and limit at -2.4 dBFS.
24. Add sync sounds at absolute peak levels at measured picture times (clicks, graphics metadata). Write a report of every event and its measured level.

### Timing file

25. Build one timing file from the measured cues and the music report: per line, a start, a window, a target length and the text. Do this before recording any narration, because the lines are fitted to these windows.

### Voice

26. Cast by measurement first (pitch, spread, pace, noise floor), then let a person choose by ear.
27. Generate new lines as paragraphs with a discarded lead-in. Cut at the quietest point in each pause using the API's timestamps.
28. Fit by retake first (a tighter read, or a slightly higher `speed` setting). Stretch at most 5%. If a line still does not fit, move the timing rather than force it.
29. Master every line through the same chain with common gains. Reuse unchanged lines.

### Mix and deliver

30. Place the lines from the timing file. Assert no overlaps and that every line is in its window.
31. Voice stem at -16 LUFS. Duck the music -9 dB under speech with 300 ms / 600 ms raised-cosine ramps.
32. Master to -14 LUFS, true peak under -1 dBTP. Fade the music, not the last word.
33. Mux a full copy (stream-copied picture, AAC 256k) and a phone copy (two-pass 1.7 Mb/s, AAC 160k).
34. Show the owner before the final check. Take notes, and start the next version from them.

---

## 6. Lessons learned and gotchas

### Planning

- Lock the grid exactly. The first music bed was about 105 BPM against a 104 BPM storyboard, and the cut ran 91.9 s instead of 90.0. From v3 on, the bar is exactly 60/104 x 4 and the length is a whole number of bars.
- Put picture, music and voice on one clock and one set of measured cues. Planned times drift; measured times do not.
- Change the edit in whole bars. Everything after the change then moves by exactly one bar and nothing else needs re-timing.

### Capture

- The device scale on the context is not enough. Without the force-scale flag the screencast is 1600x900.
- Reference stills taken in a different window size (1576x808) did not match the 1600x900 page. Measure every target from its bounding box at record time.
- Several storyboard rects were too small for the real card boxes. Log the boxes and check rects against them.
- The pane remembers full screen and column widths per profile. Use a fresh context per take.
- Dragging the mini chat's resize handle about 140 px snaps it shut. Use "Collapse the chat" instead.
- Live runs auto-approve 7 s after the approval card lands. A run booted at an approval step holds until clicked.
- The demo loop restarts after the last step. Halt the source or cut before then.
- One take failed while waiting for the Done text. Wait on robust text or a state attribute, with timeouts.
- The first request text never started AIDLC (score 0). Test the request against the product's own detection before recording.
- A scripted source may not drive every part of the UI. Here it could not show a chat reply, so one real, bounded send was needed. "Do not draw a chat that did not happen."
- Park the hidden cursor away from toolbars and map nodes, or tooltips and hover cards will open.
- The product's status text can briefly revert (a unit title went back to its queued name when verified). Frame the title out before that happens.
- Step-bar state changes shift the bar about 10 px as counter widths change. Leave room.
- The colour primaries and transfer tags did not stick on any file in the pipeline (raw takes, graphics, segments or deliverables), although the flags were passed. The raw takes also report full-range (JPEG-style) pixels. Why was not recorded. Check every output with ffprobe when replicating.

### Edit and framing

- The product draws two stretched in-between frames when switching to full screen. Replace them with the last clean frame.
- A soft-start zoom held a cropped strip of the new layout for about half a second. Ease-out fixed it.
- Pure zooms anchored on one corner avoid sideways slides and jumps.
- In reused footage, a stray cursor heading for a removed beat can appear. Hold a clean frame instead.
- "Broken pipe" lines from ffmpeg readers in the render log are harmless.
- Hard-coded times create hidden dependencies. Moving the finish take's in-point or the line before "Cortex." means editing the gate-tick times in the music script and the end-card times in the render script.

### Voice

- A deep, flat, slow narrator reads as a movie promo. A mid-register, warmer, more conversational voice was preferred.
- An agent cannot judge a voice by ear. Rank by numbers, then let a person choose.
- Paragraph recording with a discarded lead-in sounds far more natural than line-by-line takes.
- On this model, delivery tags and low stability made reads faster and noisier.
- Lossless 48 kHz output was tested and works, but was not used. Use it next time.
- Some account tiers refuse higher-bitrate MP3 output. Test the output format you want before a casting round.
- Spell acronyms in the API text as single all-caps words so they read as one run.

### Housekeeping

- Delete frame dumps, dry-run files and intermediate logs as each step finishes. Keep the encoded takes, the shot clips and the JSON files with marks and boxes; they are what makes later versions cheap.
- Keep any API key out of logs, prompts and output. Read it inside the script and send it only in the request header.
- Log every voice request with its character count, so spend is known.
