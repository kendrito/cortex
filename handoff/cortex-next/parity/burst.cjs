// D.1 "update coalescing: 1 render per frame" under the 400-agent burst, with the cause of every extra
// commit. Harness only, on the profiling build (`node scripts/build-dev.mjs --profiling` in
// integrations/aidlc writes .cache/dev-prof). Same page and query as the A09 rounds 2-4 burst run
// (`scn=general&endurance=1&speed=60&crowd=400&tasks=14`, docked and `&mode=full`, 1440x900), but the
// frames are counted differently (see "Frames" below), so its numbers are reported next to an
// A09-style recount, never as the same measurement.
//
// What it records (an init script, before React loads):
// - every React commit through the DevTools hook (`onCommitFiberRoot`; in React 18.3 it is called before
//   `flushSyncCallbacks`, so a synchronous commit set off by a layout effect is a commit of its own here):
//   its time, its render duration, the components that STARTED it (a function, class, forwardRef or memo
//   component that rendered or mounted in that commit while no component above it did: the DevTools rule,
//   a fiber rendered when it is new or has PerformedWork; a subtree whose child list is the previous one is
//   not walked) and, for every fiber walked, renders and mounts by component name. For a source push or a
//   `useFrameState` change the starter is `Pane` (or the hook's owner); for a component's own `useState`
//   set from a timer, a promise or a layout effect it is that component (with its React key);
// - the pane's update gate trace (`window.__aidlcGateTrace`, read by Pane.tsx in the harness only): a
//   commit is "reported" when the gate heard of it (`committed` between the previous commit and this one),
//   and "flush" names the gate flush that led to it, if any;
// - the frame times (`requestAnimationFrame`, from the first frame of the page) and the load event time.
//
// Frames: frame i runs from frame time i to frame time i + 1 (the last one stays open); a commit before the
// first recorded frame has frame -1. The rAF loop of the init script may start before or after React mounts
// (docked and full differ from run to run), so the mount is defined by the commit, not by the loop: the
// "mount frame" is the frame that holds the first commit started by `Pane (mount)` (frame -1 when that commit
// came before the first frame). Every commit up to and including the end of the mount frame (so every
// commit before the first frame too) is left out of the windows and reported on its own as `mountFrame`:
// each commit with its starters, reported, flush, rendered / mounted / unmounted, its page time and how many
// ms after the one before it. Whether D.1 covers the mount frame is an open question (A08a / orchestrator),
// so a second commit there is shown, never counted. The windows start at the next frame, each frame by its
// start time:
// - "warm-up/ramp": the frame after the mount frame to t0 (--warm seconds after load): the 400-agent spawn
//   and the ramp;
// - "steady": t0 to t0 + --secs.
// A09 round 4 (round-4/data/burst.cjs) started its frame loop after the load event and put every commit
// from page load, the pre-loop ones included, into its frame 0; `a09Recount` redoes that count on this
// run (frames from the load event, all commits, earlier ones in frame 0) so the two can be compared.
//
// Unmounts: `onCommitFiberUnmount(id, fiber)` is called by React for every fiber of a deleted subtree in the
// mutation phase of a commit, before that commit's `onCommitFiberRoot`; the same name rule counts them by
// component name and they are booked on that commit.
//
// Report (`out/harness-prof/burst.json` and lines per mode and window), per window: commits, frames with a
// commit, frames with more than one, commits by starting component (all commits, top 25), commits not
// started by Pane, mounts, unmounts and renders by component name (MapNode, Edge, Edges, AgentMap,
// Timeline, then the top 25), the commits the gate never heard of by starting component, the second and
// later commits of each shared frame by starting component and gate event, the most common first -> second
// pairs and every shared frame in full (`sharedFrames`, also printed: frame length, each commit's time from the frame
// start and in page time, its flush label and starters, and the gate events `kind now t frameStart` from the frame
// start to its last commit; `examples` keeps the first 15). A failing run is also written to its own
// `burst-fail-<yyyymmdd-hhmmss>.json` in the same folder, so a rerun never overwrites it. A full-screen window with 0 MapNode mounts prints "no map
// arrivals in this window" as information only (the map is idle after the ramp).
// Proof, per mode over both windows: a full-screen run is proven when it has MapNode mounts > 0 (nodes
// entered: the `arriving` path) AND MapNode or Edge unmounts > 0 (nodes or edges left the map: the
// `useLeaving` path), and the gate trace is on; otherwise its 0 proves nothing. Docked has no map: proven
// when the gate trace is on.
// Pass: 0 frames with more than one commit in BOTH windows of every mode, no errors, no requests.
// Exit 0 pass and proven, 1 fail, 3 pass with attribution unproven (2 is lib.cjs "build missing").
//   node burst.cjs [--modes=docked,full] [--secs=20] [--warm=8] [--speed=60] [--crowd=400] [--tasks=14] [--out=<dir>]
'use strict';
if (!process.argv.some(x => x.startsWith('--target='))) process.argv.push('--target=harness-prof');
const { args, launch, open, writeJson } = require('./lib.cjs');

const HOOK = `(() => {
  const C = []; const G = []; const F = [];
  const B = { C, G, F, L: null };
  let U = null;
  window.__burst = B;
  window.addEventListener('load', () => { B.L = performance.now(); }, { once: true });
  // the full gate event (requests/A08a.md item 70 (a)): kind, time, the frame callback time and the frame start (null outside frame callbacks)
  window.__aidlcGateTrace = e => { G.push([e.e, e.now, e.t == null ? null : e.t, e.frameStart == null ? null : e.frameStart]); };
  const TAGS = new Set([0, 1, 11, 15]);
  const nm = f => {
    const t = f.type;
    if (typeof t === 'function') return t.displayName || t.name || '(anon)';
    if (t && typeof t === 'object') { if (t.displayName) return t.displayName; const i = t.render || t.type; if (i) return i.displayName || i.name || '(anon)'; }
    return '(anon)';
  };
  const scan = root => {
    const origins = []; const names = {}; let rendered = 0, mounted = 0;
    const stack = [[root.current.child, false]];
    while (stack.length) {
      const top = stack.pop(); const up = top[1];
      for (let f = top[0]; f; f = f.sibling) {
        const a = f.alternate; const comp = TAGS.has(f.tag); let did = false;
        if (comp) {
          const n = nm(f);
          if (a === null) { did = true; mounted++; (names[n] || (names[n] = [0, 0]))[1]++; if (!up) origins.push(n + ' (mount)'); }
          else if ((f.flags & 1) === 1) { did = true; rendered++; (names[n] || (names[n] = [0, 0]))[0]++; if (!up) origins.push(n + (f.key != null ? '#' + f.key : '')); }
        }
        if (f.child && (a === null || f.child !== a.child)) stack.push([f.child, comp ? did : up]);
      }
    }
    return { origins, names, rendered, mounted };
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject(r) { this.renderers.set(1, r); return 1; },
    onCommitFiberRoot(id, root) {
      const t = performance.now(); let s;
      try { s = scan(root); } catch (e) { s = { origins: ['(scan failed: ' + String(e && e.message) + ')'], names: {}, rendered: 0, mounted: 0 }; }
      C.push({ t, d: root.current.actualDuration, o: s.origins.slice(0, 12), on: s.origins.length, r: s.rendered, m: s.mounted, n: s.names, u: U });
      U = null;
    },
    onCommitFiberUnmount(id, f) {
      try { if (f && TAGS.has(f.tag)) { const n = nm(f); if (!U) U = {}; U[n] = (U[n] || 0) + 1; } } catch (e) { /* never break React */ }
    },
    onPostCommitFiberRoot() {}, checkDCE() {},
  };
  const raf = window.requestAnimationFrame.bind(window);
  const loop = t => { F.push(t); raf(loop); };
  raf(loop);
})();`;

const FLUSH = new Set(['open-flush', 'frame-flush', 'micro-flush', 'flush-now']);
const WATCH = ['MapNode', 'Edge', 'Edges', 'AgentMap', 'Timeline'];
const r2 = x => Math.round(x * 100) / 100;
const bare = o => o.replace(/#.*$/u, '');
const isPane = s => s === 'Pane' || s === 'Pane (mount)';
const inc = (m, k, n = 1) => { m[k] = (m[k] || 0) + n; };
const top = (m, n) => Object.entries(m).sort((x, y) => y[1] - x[1]).slice(0, n).map(([k, v]) => ({ k, n: v }));
const starters = c => [...new Set(c.o.map(bare))];

/** Every commit with its gate match: reported (the gate heard of it) and the flush that led to it. */
function withGate(raw) {
  const g = raw.G; let gi = 0; let prevT = -Infinity;
  return raw.C.map(c => {
    let reported = false; let flush = null;
    while (gi < g.length && g[gi][1] <= c.t) {
      if (g[gi][1] > prevT) { if (g[gi][0] === 'committed') reported = true; if (FLUSH.has(g[gi][0])) flush = g[gi][0]; }
      gi++;
    }
    prevT = c.t;
    return { ...c, reported, flush };
  });
}

/** Frame index of each commit: frame i runs from fr[i] to fr[i + 1], the last one stays open; -1 before fr[0]. */
function frameIndex(fr, commits) {
  const out = []; let i = 0;
  for (const c of commits) {
    if (!fr.length || c.t < fr[0]) { out.push(-1); continue; }
    while (i < fr.length - 1 && fr[i + 1] <= c.t) i++;
    out.push(i);
  }
  return out;
}

/** A gate event as the report shows it: kind, now, t and frameStart, page times to two decimals (null when absent). */
const gateEvent = g => ({ kind: g[0], now: r2(g[1]), t: g[2] == null ? null : r2(g[2]), frameStart: g[3] == null ? null : r2(g[3]) });

/**
 * One window: the frames with index in [lo, hi) and the commits that fall in them. Every frame with more than one
 * commit is kept whole in `sharedFrames` (requests/A08a.md item 70 (b)): its length, each commit's time from the frame
 * start and in page time, its flush label and starters, and every gate event from the frame start to the frame's last
 * commit; `examples` stays the first 15 of them.
 */
function summarise(fr, commits, idx, lo, hi, label, gates = []) {
  const per = new Map(); const list = [];
  for (let k = 0; k < commits.length; k++) {
    const fi = idx[k];
    if (fi < 0 || fi < lo || fi >= hi) continue;
    list.push(commits[k]);
    if (!per.has(fi)) per.set(fi, []);
    per.get(fi).push(commits[k]);
  }
  const all = {}; const unreported = {}; let unreportedN = 0; let notPane = 0;
  const mounts = {}; const renders = {}; const unmounts = {};
  for (const c of list) {
    const s = starters(c);
    for (const o of s) inc(all, o);
    if (!s.some(isPane)) notPane++;
    if (!c.reported) { unreportedN++; for (const o of s) inc(unreported, o); }
    for (const [n, v] of Object.entries(c.n || {})) { if (v[0]) inc(renders, n, v[0]); if (v[1]) inc(mounts, n, v[1]); }
    for (const [n, v] of Object.entries(c.u || {})) inc(unmounts, n, v);
  }
  const extra = {}; const extraKind = {}; const pairs = {}; const shared = []; let multi = 0;
  for (const [fi, fl] of [...per].sort((x, y) => x[0] - y[0])) {
    if (fl.length < 2) continue;
    multi++;
    for (let k = 1; k < fl.length; k++) {
      const c = fl[k];
      for (const o of starters(c)) inc(extra, o);
      inc(extraKind, `${c.reported ? 'reported' : 'NOT reported'} / ${c.flush || 'no flush'}`);
      inc(pairs, `${starters(fl[k - 1]).join('+') || '(none)'} -> ${starters(c).join('+') || '(none)'}`);
    }
    const start = fr[fi]; const last = fl[fl.length - 1].t;
    shared.push({
      frame: fi, frameAtMs: r2(start - fr[0]), frameStartMs: r2(start), frameMs: fi + 1 < fr.length ? r2(fr[fi + 1] - start) : null,
      commits: fl.map(c => ({ atMs: r2(c.t - start), atPageMs: r2(c.t), renderMs: r2(c.d), reported: c.reported, flush: c.flush, starters: starters(c), rendered: c.r, mounted: c.m, origins: c.o, moreOrigins: Math.max(0, c.on - c.o.length) })),
      gate: gates.filter(g => g[1] >= start && g[1] <= last).map(gateEvent),
    });
  }
  const durs = list.map(c => c.d).sort((x, y) => x - y);
  const q = p => (durs.length ? r2(durs[Math.min(durs.length - 1, Math.floor(durs.length * p))]) : null);
  const pick = m => Object.fromEntries(WATCH.map(n => [n, m[n] || 0]));
  const end = Math.min(hi, fr.length);
  return {
    window: label,
    fromMs: lo < fr.length ? r2(fr[lo] - fr[0]) : null,
    toMs: end < fr.length ? r2(fr[end] - fr[0]) : (fr.length ? r2(fr[fr.length - 1] - fr[0]) : null),
    frames: Math.max(0, end - lo),
    commits: list.length, framesWithCommit: per.size, framesWithMoreThanOneCommit: multi,
    sharedPct: per.size ? r2((multi / per.size) * 100) : 0,
    renderMs: { p50: q(0.5), p95: q(0.95), p99: q(0.99), max: durs.length ? r2(durs[durs.length - 1]) : null },
    commitsByStartingComponent: top(all, 25),
    commitsNotStartedByPane: notPane,
    mounts: { watched: pick(mounts), top: top(mounts, 25) },
    unmounts: { watched: pick(unmounts), top: top(unmounts, 25) },
    renders: { watched: pick(renders), top: top(renders, 25) },
    notReportedToGate: { commits: unreportedN, byStartingComponent: top(unreported, 25) },
    extraCommits: { byStartingComponent: top(extra, 25), byGate: top(extraKind, 10), pairs: top(pairs, 12) },
    examples: shared.slice(0, 15),
    sharedFrames: shared,
  };
}

/** The A09 round-4 count on this run: frames from the load event on, every commit, earlier ones in frame 0. */
function a09Recount(raw, commits) {
  const from = raw.L ?? (raw.F.length ? raw.F[0] : 0);
  const fr = raw.F.filter(t => t >= from);
  const per = new Map(); let i = 0; let frame0Early = 0; const frame0 = [];
  for (const c of commits) {
    if (!fr.length) break;
    if (c.t < fr[0]) frame0Early++;
    while (i < fr.length - 1 && fr[i + 1] <= c.t) i++;
    per.set(i, (per.get(i) || 0) + 1);
    if (i === 0) frame0.push(c);
  }
  let multi = 0; for (const v of per.values()) if (v > 1) multi++;
  const s0 = {}; for (const c of frame0) for (const o of starters(c)) inc(s0, o);
  const f0 = per.get(0) || 0;
  return {
    note: 'A09 round 4 way: frames from the load event, every commit from page load, the ones before the first such frame put into frame 0. Not the pass measure.',
    loadAtMs: raw.L == null ? null : r2(raw.L), frames: fr.length, commits: commits.length, framesWithCommit: per.size, framesWithMoreThanOneCommit: multi,
    frame0: { commits: f0, beforeItsStart: frame0Early, byStartingComponent: top(s0, 10) },
    sharedFramesBesidesFrame0: multi - (f0 > 1 ? 1 : 0),
  };
}

const sum = m => Object.values(m || {}).reduce((x, y) => x + y, 0);

/**
 * The mount frame, the same way in both modes: the frame that holds the first commit started by
 * `Pane (mount)` (-1 when it came before the first recorded frame; the first commit if no such commit was
 * seen). Every commit with a frame index up to it is left out of the windows (frame indexes never go down,
 * so that is every commit before the first frame too); the windows start at `lo`, the next frame.
 */
function mountFrame(fr, commits, idx) {
  let k = commits.findIndex(c => starters(c).includes('Pane (mount)'));
  const found = k >= 0;
  if (!found) k = commits.length ? 0 : -1;
  const f = k >= 0 ? idx[k] : -1;
  const out = [];
  for (let j = 0; j < commits.length && idx[j] <= f; j++) out.push(commits[j]);
  const before = out.filter((_, j) => idx[j] < 0).length;
  const base = f >= 0 ? fr[f] : (out.length ? out[0].t : 0);
  return {
    lo: f + 1,
    report: {
      note: 'every commit up to and including the end of the frame that holds the Pane (mount) commit (or every commit before the first frame, if that is later): left out of both windows, shown here so a second commit in it stays visible. Whether D.1 covers this frame is an open question (A08a / orchestrator).',
      paneMountFound: found,
      frame: f >= 0 ? f : 'before the first frame',
      frameAtMs: f >= 0 ? r2(fr[f] - fr[0]) : null,
      frameMs: f >= 0 && f + 1 < fr.length ? r2(fr[f + 1] - fr[f]) : null,
      beforeFirstFrame: before,
      commits: out.length,
      moreThanOneCommit: out.length > 1,
      list: out.slice(0, 20).map((c, j) => ({
        atPageMs: r2(c.t), atMs: r2(c.t - base), apartMs: j ? r2(c.t - out[j - 1].t) : null, renderMs: r2(c.d),
        starters: starters(c), reported: c.reported, flush: c.flush, rendered: c.r, mounted: c.m, unmounted: sum(c.u),
      })),
      moreCommits: Math.max(0, out.length - 20),
    },
  };
}

/** Proof per mode, over both windows (see the header). */
function proof(mode, wins, gateTraceOn) {
  const n = (k, name) => wins.reduce((x, w) => x + (w[k].watched[name] || 0), 0);
  const p = { gateTraceOn, mapNodeMounts: n('mounts', 'MapNode'), edgeMounts: n('mounts', 'Edge'), mapNodeUnmounts: n('unmounts', 'MapNode'), edgeUnmounts: n('unmounts', 'Edge') };
  const why = [];
  if (!gateTraceOn) why.push('no gate trace (is this the real Pane?)');
  if (mode === 'full') {
    if (p.mapNodeMounts === 0) why.push('no MapNode mounts in either window (no map arrivals)');
    if (p.mapNodeUnmounts + p.edgeUnmounts === 0) why.push('no MapNode or Edge unmounts in either window (nothing left the map)');
  }
  return { ...p, rule: mode === 'full' ? 'MapNode mounts > 0 and MapNode or Edge unmounts > 0 over both windows, gate trace on' : 'gate trace on (docked has no map)', proven: why.length === 0, why };
}

function analyse(raw, t0) {
  const fr = raw.F;
  const commits = withGate(raw);
  const idx = frameIndex(fr, commits);
  const mf = mountFrame(fr, commits, idx);
  let cut = fr.findIndex(t => t >= t0); if (cut < 0) cut = fr.length;
  cut = Math.max(cut, mf.lo);
  return {
    firstFrameAtMs: fr.length ? r2(fr[0]) : null, t0AtMs: r2(t0), frames: fr.length, gateEvents: raw.G.length,
    mountFrame: mf.report,
    windows: {
      'warm-up/ramp': summarise(fr, commits, idx, mf.lo, cut, 'warm-up/ramp', raw.G),
      steady: summarise(fr, commits, idx, cut, Infinity, 'steady', raw.G),
    },
    a09Recount: a09Recount(raw, commits),
  };
}

(async () => {
  const a = args();
  const modes = String(a.modes || 'docked,full').split(',').filter(Boolean);
  const secs = Number(a.secs || 20), warm = Number(a.warm || 8);
  const base = `scn=general&endurance=1&speed=${String(a.speed || 60)}&crowd=${String(a.crowd || 400)}&tasks=${String(a.tasks || 14)}`;
  const b = await launch();
  const result = { query: base, secs, warm, windows: ['mount frame: every commit up to the end of the frame that holds the Pane (mount) commit (reported apart, not counted)', 'warm-up/ramp: the next frame to t0 (load + warm)', 'steady: t0 to t0 + secs'], modes: {}, unproven: [], info: [], errors: [], requests: [] };
  const list = xs => xs.slice(0, 4).map(x => `${x.k} ${x.n}`).join(', ') || 'none';
  for (const mode of modes) {
    const query = base + (mode === 'full' ? '&mode=full' : '');
    const { ctx, page, errs, requests } = await open(b, a.target, query, { init: HOOK });
    await page.waitForTimeout(warm * 1000);
    const t0 = await page.evaluate(() => performance.now());
    await page.waitForTimeout(secs * 1000);
    const raw = await page.evaluate(() => { const w = window.__burst; return { C: w.C.slice(), G: w.G.slice(), F: w.F.slice(), L: w.L, stats: window.__aidlcDev && window.__aidlcDev.source && window.__aidlcDev.source.stats }; });
    await ctx.close();
    const r = analyse(raw, t0);
    r.stats = raw.stats || null;
    r.gateTraceOn = raw.G.length > 0;
    r.proof = proof(mode, Object.values(r.windows), r.gateTraceOn);
    result.modes[mode] = r;
    for (const e of errs) result.errors.push(`${mode}: ${e}`);
    for (const q of requests) result.requests.push(`${mode}: ${q}`);
    const mf = r.mountFrame;
    const mfl = mf.list.map(c => `${c.apartMs == null ? '' : `+${c.apartMs} ms `}${c.starters.join('+') || '(none)'} [${c.reported ? 'reported' : 'NOT reported'}, ${c.flush || 'no flush'}, rendered ${c.rendered}, mounted ${c.mounted}]`).join('; ');
    console.log(`burst ${mode} mount frame (${typeof mf.frame === 'number' ? `frame ${mf.frame} at ${mf.frameAtMs} ms` : mf.frame}${mf.paneMountFound ? '' : ', NO Pane (mount) commit seen: first commit used'}; first frame at ${r.firstFrameAtMs} ms page time; ${mf.beforeFirstFrame} before it): ${mf.commits} commits${mf.moreCommits ? ` (first 20 listed)` : ''}: ${mfl || 'none'}; not counted (open question: does D.1 cover the mount frame?)${r.gateTraceOn ? '' : ' (NO gate trace: is this the real Pane?)'}`);
    if (mf.moreThanOneCommit) result.info.push(`${mode}: the mount frame holds ${mf.commits} commits (${mf.list.map(c => c.starters.join('+')).join(' -> ')}); not counted, open question for A08a / orchestrator`);
    if (!mf.paneMountFound) result.unproven.push(`${mode}: no Pane (mount) commit seen, the mount frame is the first commit's frame`);
    for (const w of Object.values(r.windows)) {
      const m = w.mounts.watched; const u = w.unmounts.watched;
      console.log(`burst ${mode} ${w.window}: ${w.commits} commits, ${w.framesWithMoreThanOneCommit} of ${w.framesWithCommit} frames with a commit had more than one (${w.sharedPct} %); render p95 ${w.renderMs.p95} ms; not started by Pane ${w.commitsNotStartedByPane}; starters ${list(w.commitsByStartingComponent)}; not reported to the gate ${w.notReportedToGate.commits} (${list(w.notReportedToGate.byStartingComponent)}); extra commits by starter: ${list(w.extraCommits.byStartingComponent)}; mounts MapNode ${m.MapNode}, Edge ${m.Edge}, AgentMap ${m.AgentMap}; unmounts MapNode ${u.MapNode}, Edge ${u.Edge}, AgentMap ${u.AgentMap}`);
      // every shared frame in full, so the next one is diagnosable from the report alone (requests/A08a.md item 70 (b))
      for (const s of w.sharedFrames) {
        const cs = s.commits.map(c => `+${c.atMs} ms (page ${c.atPageMs}) ${c.flush || 'no flush'} ${c.starters.join('+') || '(none)'}`).join('; ');
        const gs = s.gate.map(g => `${g.kind} ${g.now} ${g.t} ${g.frameStart}`).join(', ') || 'none';
        console.log(`burst ${mode} ${w.window} shared frame ${s.frame} at ${s.frameAtMs} ms (start ${s.frameStartMs}, frameMs ${s.frameMs}): commits ${cs}; gate events (kind now t frameStart) ${gs}`);
      }
      if (mode === 'full' && m.MapNode === 0) {
        const line = `${mode} ${w.window}: no map arrivals in this window (information only, not the verdict)`;
        console.log(`burst ${line}`);
        result.info.push(line);
      }
    }
    const p = r.proof;
    console.log(`burst ${mode} proof: ${p.proven ? 'proven' : 'UNPROVEN'} (${p.rule}): MapNode mounts ${p.mapNodeMounts}, Edge mounts ${p.edgeMounts}, MapNode unmounts ${p.mapNodeUnmounts}, Edge unmounts ${p.edgeUnmounts}${p.why.length ? `; ${p.why.join('; ')}` : ''}`);
    if (!p.proven) result.unproven.push(`${mode}: ${p.why.join('; ')}`);
    const x = r.a09Recount;
    console.log(`burst ${mode} A09 recount: ${x.framesWithMoreThanOneCommit} of ${x.framesWithCommit} (frame 0 holds ${x.frame0.commits} commits, ${x.frame0.beforeItsStart} from before it: ${list(x.frame0.byStartingComponent)}; shared besides frame 0: ${x.sharedFramesBesidesFrame0})`);
  }
  await b.close();
  result.ok = Object.values(result.modes).every(m => Object.values(m.windows).every(w => w.framesWithMoreThanOneCommit === 0)) && result.errors.length === 0 && result.requests.length === 0;
  result.verdict = !result.ok ? 'FAIL' : result.unproven.length ? 'pass, attribution unproven' : 'pass';
  const file = writeJson(a.outDir, 'burst.json', result);
  // a failing run also goes to a file of its own that a rerun never overwrites (requests/A08a.md item 70 (c)); burst.json stays the latest run
  let failFile = null;
  if (!result.ok) {
    const d = new Date(); const p2 = n => String(n).padStart(2, '0');
    failFile = writeJson(a.outDir, `burst-fail-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.json`, result);
  }
  console.log(`burst: ${result.verdict}; errors ${result.errors.length}, requests ${result.requests.length}; report ${file}${failFile ? `; failing run kept in ${failFile}` : ''}`);
  process.exitCode = !result.ok ? 1 : result.unproven.length ? 3 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
