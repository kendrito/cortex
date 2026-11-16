/**
 * Detail blocks (layer and inspector), the full-screen layout, plan column, map, tooltip and timeline
 * (mockup lines 375-392 and 394-565). Used by the layer content and the full-screen components (A08c).
 * Mockup vocabulary; `scopeCss` prefixes it.
 */

export const DETAILS_CSS = String.raw`
/* detail blocks (layer + inspector) */
.dt-k{font-size:11.5px;color:var(--ink-3)}
.dt-title{font:600 16px/22px var(--font-display);margin:2px 0 6px}
.kv{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 12px}
.h4{font-size:12px;color:var(--ink-3);margin:16px 0 6px;font-weight:500}
.reqrow{display:grid;grid-template-columns:62px minmax(0,1fr) auto;gap:10px;padding:8px 10px;border-radius:var(--r-ctl);font-size:12.5px;line-height:18px;align-items:start;width:100%}
@media (hover:hover){ .reqrow:hover{background:var(--surface-2)} }
.reqrow .id{font-weight:600}
.cv{font-size:11.5px;white-space:nowrap}
.cv.passed{color:var(--ok-text)} .cv.static{color:var(--wait)} .cv.not_run,.cv.unknown{color:var(--ink-3)} .cv.failed{color:var(--bad-text)}
.hist{display:flex;flex-direction:column;font-size:12.5px;line-height:18px}
.hist > div{margin-bottom:6px}
.hist div{display:grid;grid-template-columns:42px minmax(0,1fr);gap:8px;color:var(--ink-2)}
.hist span{color:var(--ink-3)}
.hist div.none{display:block;color:var(--ink-3)}
.chips{display:flex;gap:4px;margin:4px 0 10px}
.chips button{padding:3px 10px;border-radius:var(--r-sm);font-size:12px;color:var(--ink-2);min-height:24px}
.chips button[aria-pressed="true"]{background:var(--surface-3);color:var(--ink)}
`

export const FULL_CSS = String.raw`
/* full screen */
.fs{position:absolute;inset:0;display:grid;grid-template-rows:auto minmax(0,1fr);grid-template-columns:minmax(0,1fr)}
.fs-top{display:grid;grid-template-columns:minmax(200px,360px) minmax(0,1fr) auto;gap:28px;align-items:center;padding:18px 24px 16px;border-bottom:.5px solid var(--line)}
.fs-top .title{font-size:18px;line-height:24px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fs-top .meta{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fs-top .right{display:flex;gap:20px;align-items:center}
.fs-top .hd{min-width:0}
.stat{display:flex;flex-direction:column;align-items:flex-end}
.stat b{font:600 18px/22px var(--font-display);letter-spacing:-.01em;white-space:nowrap}
.stat b small{font-size:13px;color:var(--ink-3);font-weight:400}
.stat span{font-size:11.5px;color:var(--ink-3);white-space:nowrap}
/* the column widths are the design's clamps unless the person dragged a splitter (--lw, --rw from FullShell, clamped there) */
.fs-main{display:grid;grid-template-columns:var(--lw,clamp(256px,22cqw,288px)) minmax(0,1fr) var(--rw,clamp(320px,28cqw,368px));grid-template-rows:minmax(0,1fr);min-height:0;position:relative}
.fs-left{grid-column:1;grid-row:1;border-right:.5px solid var(--line);overflow:auto;min-width:0;padding:16px 14px 24px;scrollbar-width:thin}
.fs-mapwrap{grid-column:2;grid-row:1;position:relative;min-width:0;min-height:0;overflow:hidden}
.fs-right{grid-column:3;grid-row:1;border-left:.5px solid var(--line);display:flex;flex-direction:column;min-height:0;min-width:0}
.fs-now{padding:14px 14px 0;flex:none}
.fs-now .nc-title{font-size:16px;line-height:22px}
/* (r3) sizes in this column come from fitRight() (spec 3.2 order); the inspector takes what is left */
.insp{flex:1 1 0;overflow:auto;padding:14px 20px 16px;scrollbar-width:thin;min-height:0}
/* last resort in a short window: the Now card scrolls inside itself */
.fs-right.tight #r-now{overflow:auto;scrollbar-width:thin}
.mchat.min{flex-shrink:0}
.fs-right > #r-det{flex:none}
.fs-right > #r-det > div{padding:14px 14px 0}
/* owner request 2026-11-15 (DEVIATIONS row 133): splitters over the column lines (the .5px lines stay); an 8 px
   invisible hit area, the 2 px accent line on hover, keyboard focus and while dragging; no layout space of their own */
.fs-split{position:absolute;z-index:10;touch-action:none;outline:none}
.fs-split::before{content:"";position:absolute;background:var(--run);opacity:0;transition:opacity .15s;pointer-events:none}
.fs-split.col{top:0;bottom:0;width:8px;cursor:col-resize}
/* the hit area starts 2 px before the column line, so it stays off the thin scrollbars beside it; the accent line sits on the line */
.fs-split.col::before{top:0;bottom:0;left:1px;width:2px}
.fs-split.plan{left:calc(var(--lw,clamp(256px,22cqw,288px)) - 2px)}
.fs-split.side{right:calc(var(--rw,clamp(320px,28cqw,368px)) - 6px)}
.fs-split.row{position:relative;flex:none;height:8px;margin:-4px 0;cursor:row-resize;z-index:3}
.fs-split.row::before{left:0;right:0;top:3px;height:2px}
@media (hover:hover){ .fs-split:hover::before{opacity:1} }
.fs-split.drag::before,.fs-split:focus-visible::before{opacity:1}
/* a chat height the person set can be under the box's 200 px minimum, down to the 120 px snap (FullShell) */
.fs-right .mchat.usr{min-height:46px}
.drawer-btn{display:none}
/* (r3) the plan-column toggle is a labelled control, unlike the host strip's sidebar icon above it */
.drawer-btn.btn{min-height:30px;padding:0 11px 0 9px;font-size:12.5px;gap:6px}
.drawer-btn[aria-expanded="true"]{background:var(--surface-3);color:var(--ink)}
@container pane (max-width:1179px){
  .track.wide .lb{opacity:0} .track.wide .ph.now .lb{opacity:1} .track.wide .gid{display:none}
  .fs-main{grid-template-columns:minmax(0,1fr) var(--rw,320px)}
  .fs-mapwrap{grid-column:1} .fs-right{grid-column:2}
  .fs-split.plan{display:none}
  .fs-split.side{right:calc(var(--rw,320px) - 6px)}
  .fs-left{display:none;position:absolute;left:0;top:0;bottom:0;width:300px;z-index:12;background:var(--surface);box-shadow:var(--shadow);border-right:0}
  .fs-main.drawer .fs-left{display:block}
  .drawer-btn{display:inline-flex}
}
/* (r3) stacked (560 to 859 px): the Now card is a band above the map, so an approval is never below the fold;
   the inspector and the chat stack under the map */
@container pane (max-width:859px){
  .fs-top{grid-template-columns:minmax(0,1fr) auto;gap:12px 16px}
  .fs-top .trk{grid-column:1 / -1;grid-row:2}
  .fs-top .stat.tok{display:none}
  .fs-main{grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(440px,56cqh) auto auto;overflow:auto;align-content:start}
  .fs-right{display:contents}
  .fs-split{display:none}
  .fs-right > #r-det{grid-column:1;grid-row:1}
  .fs-right > .fs-now{grid-column:1;grid-row:2;padding:12px 16px 14px;border-bottom:.5px solid var(--line)}
  .fs-mapwrap{grid-column:1;grid-row:3;min-height:440px}
  .insp{grid-column:1;grid-row:4;max-height:280px;flex:none;border-top:.5px solid var(--line)}
  .mchat{grid-column:1;grid-row:5;height:300px;min-height:300px}
  .mchat.min{height:46px;min-height:46px}
}
.fs .plan-h{display:flex;justify-content:space-between;align-items:baseline;gap:10px;padding:2px 6px 6px}
.fs .plan-h b{font-size:13px;font-weight:600}
.fs .plan-h .muted{font-size:11.5px}
.fs-left section{margin-bottom:18px}
.whyo{margin:0 6px 10px;font-size:12px;color:var(--ink-2)}
.whyo summary{cursor:pointer;color:var(--run-text);font-weight:500;list-style:none;min-height:24px;display:flex;align-items:center;gap:6px}
.whyo summary::-webkit-details-marker{display:none}
.whyo summary svg{transition:transform .2s}
.whyo[open] summary svg{transform:rotate(90deg)}
.whyo p{margin:4px 0 0;line-height:18px}
.ms-h{display:flex;justify-content:space-between;gap:8px;padding:8px 6px 4px;font-size:12px;color:var(--ink-3)}
.ms-h b{color:var(--ink-2);font-weight:600}
.ms-h .od{color:var(--wait);font-weight:500}
.prow{display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-radius:var(--r-ctl);width:100%;min-height:40px}
.prow.sel{background:var(--surface-2)}
@media (hover:hover){ .prow:hover{background:var(--surface-2)} }
.prow .l1{display:flex;gap:8px;align-items:baseline;font-size:12.5px;line-height:17px}
.prow .l1 .n{color:var(--ink-3);width:22px;flex:none}
.prow .l1 .t{flex:1;min-width:0;font-weight:500;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.prow .l2{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;padding-left:30px;font-size:11.5px;line-height:14px;min-width:0}
.prow .rail i{width:10px}
.prow .l2 .st{white-space:normal;flex:0 1 auto;min-width:0;font-weight:500}
.healthl{font-size:12.5px;color:var(--ink-2);padding:0 6px;line-height:21px;display:flex;flex-direction:column;align-items:flex-start}
/* adversarial P6-11: Activity and Stop campaign are 24 px targets; the negative margin keeps the 21 px lines */
.healthl .link{display:inline-flex;align-items:center;min-height:24px;margin:-1.5px 0}
/* Activity and Stop campaign on adjacent lines: the second box starts where the first ends (no 3 px overlap), so the block is 3 px taller only in a running campaign */
.healthl .link+.link{margin-top:1.5px}
/* loading in full screen: one centred column (max 520 px), spec 9 */
.fs-load .fs-now{padding:12px 0 0}
.fs-load .dk-head{padding:0}
.fs-load .ltrack{padding:18px 0 4px}
`

export const MAP_CSS = String.raw`
/* map area */
.viewsw{position:absolute;left:16px;top:16px;z-index:6;display:flex;gap:2px;padding:2px;border-radius:var(--r-sm);background:var(--surface-2);box-shadow:inset 0 0 0 .5px var(--line)}
.viewsw button{padding:3px 12px;border-radius:6px;font-size:12px;color:var(--ink-2);min-height:24px;text-align:center}
.viewsw button[aria-pressed="true"]{background:var(--surface);color:var(--ink);box-shadow:var(--shadow-soft)}
.map{position:absolute;inset:0;overflow-x:hidden;overflow-y:auto;scrollbar-width:thin}
.map-in{position:relative;width:100%}
.map svg.edges{position:absolute;left:0;top:0;width:100%;overflow:visible;pointer-events:none}
.edge{fill:none;stroke:var(--line-2);stroke-width:1.25;transition:stroke .3s,opacity .25s}
.edge.live{stroke:var(--run-line)}
.edge.fail{stroke:var(--bad);opacity:.5}
.edge.done{stroke:var(--line)}
.edge.new{stroke-dasharray:var(--len);stroke-dashoffset:var(--len);animation:draw .42s var(--ease) forwards}
.edge.out{opacity:0}
.edge.hand{stroke:var(--run);stroke-width:1.5;stroke-dasharray:3 4;opacity:0;transition:opacity .25s}
.edge.hand.on{opacity:.9}
.orbit{fill:none;stroke:var(--orbit);stroke-width:1;stroke-dasharray:1 5;stroke-linecap:round}
.pulsedot{fill:var(--run)}
.glow{fill:url(#g-run);transition:opacity .6s}
.nodes{position:absolute;left:0;top:0;width:100%}
.mn{position:absolute;left:0;top:0;transition:transform .56s var(--ease),opacity .4s var(--ease);will-change:transform;border-radius:var(--r-ctl)}
.mn.enter{opacity:0}
/* (r4) a node that is travelling to its seat shows its label only for the last part of the glide */
.mn .lbl{transition:opacity .26s var(--ease)}
.mn.arr .lbl{opacity:0;transition:none}
.mn.leave{opacity:0 !important;transition:opacity .35s;pointer-events:none}
.mn.leave.fast{transition:opacity .15s}
/* (r4) a station's status phrase stays whole and breaks at the comma before the count */
.n-st .act .stw{display:inline-block;max-width:100%}
.n-orch{display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center}
.n-orch .core{width:58px;height:58px;border-radius:50%;corner-shape:round;background:var(--ink);color:var(--surface);display:grid;place-items:center;position:relative;box-shadow:var(--core-shadow)}
.n-orch .core::before{content:"";position:absolute;inset:-7px;border-radius:50%;corner-shape:round;border:1.5px solid transparent}
.n-orch.s-running .core::before{border-top-color:var(--run);border-left-color:var(--run);animation:spin 2.2s linear infinite}
.n-orch.s-waiting .core::before{border-color:var(--wait-fill)}
.n-orch.s-done .core::before{border-color:var(--ok)}
.n-orch.s-paused .core::before{border-color:var(--idle)}
.n-orch .lbl{display:block;text-shadow:0 0 2px var(--surface),0 0 4px var(--surface),0 0 6px var(--surface)}
.n-orch .act{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;font-size:12px;line-height:16px}
.n-st{display:flex;align-items:center;gap:10px;padding:2px}
.n-st .lbl{width:var(--stw,128px);min-width:0}
.n-st .lbl .who{font-size:12.5px;line-height:16px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:normal}
.n-st .lbl .act{font-size:11.5px;line-height:15px;color:var(--ink-3);font-weight:500;white-space:normal;overflow:visible}
/* (r3) ghost stations: dotted outline in the idle colour at 60 % */
.n-ghost{display:flex;align-items:center;gap:12px;pointer-events:none}
.n-ghost .gdisc{width:48px;height:48px;border-radius:50%;corner-shape:round;border:2px dotted color-mix(in srgb,var(--idle) 60%,transparent);flex:none}
.n-ghost .glbl{font-size:12.5px;line-height:17px;color:var(--ink-3);width:var(--stw,140px)}
.n-st .disc{width:48px;height:48px;border-radius:50%;corner-shape:round;background:var(--surface);box-shadow:var(--shadow-soft);display:grid;place-items:center;position:relative;flex:none}
.n-st .disc svg{position:absolute;inset:0}
.n-st .disc b{font:600 13px/1 var(--font-display);position:relative}
.n-st .disc b small{font-size:9px}
.n-st.sel .disc{box-shadow:0 0 0 2px var(--run)}
/* adversarial P6-7: a pending station dims its disc only; its title drops to ink-2 (4.5:1 kept), not the whole node to 62 % */
.n-st.pending .disc{opacity:.62}
.n-st.pending .lbl .who{color:var(--ink-2)}
.n-st.group .disc{background:var(--surface-2)}
.n-ag{display:flex;align-items:center;gap:9px}
.n-ag .anode{width:28px;height:28px}
.n-ag .lbl{width:var(--agw,200px);min-width:0;display:block}
.n-ag .who{font-size:12.5px;line-height:16px;font-weight:600}
.n-ag .act{font-size:11.5px;line-height:15px}
/* adversarial P6-7: the same pattern as the lane rows: the agent disc dims, the name drops to ink-2, the activity and failure text keep full contrast */
.n-ag>.anode{transition:box-shadow .25s,color .25s,background .25s,opacity .25s}
.n-ag.s-done>.anode,.n-ag.s-failed.linger>.anode{opacity:.5}
.n-ag.s-done .nm,.n-ag.s-failed.linger .nm{color:var(--ink-2)}
.n-ag.sel .anode{box-shadow:0 0 0 2px var(--run)}
.n-chip{font-size:11.5px;color:var(--ink-2);padding:3px 10px;border-radius:999px;corner-shape:round;background:var(--surface-3);white-space:nowrap;min-height:24px;display:inline-flex;align-items:center}
.maptools{position:absolute;left:16px;bottom:16px;display:flex;gap:6px 14px;font-size:11.5px;color:var(--ink-3);z-index:3;flex-wrap:wrap;pointer-events:none}
.maptools span{display:inline-flex;gap:6px;align-items:center;white-space:nowrap}
/* the shared gate tooltip (map stations) */
.tip{position:absolute;z-index:20;pointer-events:none;background:var(--surface);border-radius:var(--r-ctl);box-shadow:var(--shadow);padding:10px 12px;font-size:12px;line-height:18px;min-width:220px;opacity:0;transition:opacity .15s}
.tip.on{opacity:1}
/* pane addition (live full screen 1440, L10 and L3-av1: a vertical scrollbar and about 20 px of scroll on every map): the hidden tip had no place of its own, so it sat at its static position after .map-in and its empty padding box overflowed .map{overflow-y:auto}. It starts at the map's top left; a hiding tip keeps its rows and place while it fades (mockup hideTip), and once the fade ends the tooltip drops them, and an empty tip has no box at all, so a hidden tip never adds scroll and never shows its shadow there */
.tip{left:0;top:0}
.tip:empty{padding:0;min-width:0;box-shadow:none}
.tip .tl{display:grid;grid-template-columns:10px 46px minmax(0,1fr);gap:6px;align-items:center;color:var(--ink-2);padding:0 4px;border-radius:6px}
.tip .tl.hi{background:var(--surface-3);color:var(--ink)}
.tip .tl b{font-weight:600;font-size:11.5px}
.tip .th{font-weight:600;margin-bottom:4px}
`

export const TIMELINE_CSS = String.raw`
/* timeline */
.tlv[hidden],.map[hidden]{display:none}
.tlv{position:absolute;inset:0;padding:64px 20px 44px;display:flex;flex-direction:column;min-height:0}
.tl-scroll{flex:0 1 auto;overflow:auto;min-height:0;scrollbar-width:thin}
.tl-grid{display:grid;grid-template-columns:150px minmax(0,1fr);position:relative}
.tl-lbl{height:20px;display:flex;align-items:center;gap:7px;font-size:11.5px;color:var(--ink-2);padding-right:10px;min-width:0}
.tl-lbl .tlname{flex:1;min-width:0;white-space:nowrap}
.tl-plot{position:relative}
.tl-lane{height:20px;position:relative;border-bottom:.5px solid var(--line)}
.tl-seg{position:absolute;top:3px;height:14px;border-radius:7px;background:var(--idle);transition:left 1s linear,width 1s linear;display:flex;align-items:center;justify-content:center;overflow:visible}
/* pane change (adversarial P6-16): a bar that carries a label uses the text-strength value as its fill, so the on-strong label meets 4.5:1 in both themes */
.tl-seg.cur{background:var(--run-text)}
.tl-seg.failed{background:var(--bad-text)}
.tl-seg.done{background:var(--idle)}
.tl-seg span{position:absolute;top:0;font-size:10.5px;line-height:14px;color:var(--ink);font-weight:600;pointer-events:none;white-space:nowrap}
.tl-seg.cur span,.tl-seg.failed span{color:var(--on-strong)}
.tl-seg .x{position:absolute;right:-9px;top:1px;width:8px;height:12px;color:var(--bad-text);font-size:11px;line-height:12px}
.tl-seg.wide span{display:block}
.tl-seg button{position:absolute;inset:-7px 0;min-height:20px;width:100%}
.tl-links{position:absolute;left:150px;top:0;right:0;pointer-events:none;overflow:visible}
.tl-links path{fill:none;stroke-width:1.2;vector-effect:non-scaling-stroke}
.tl-links .spawn{stroke:var(--line-2);stroke-dasharray:3 3}
.tl-links .handoff{stroke:var(--run)}
.tl-dot{position:absolute;width:5px;height:5px;border-radius:50%;corner-shape:round;background:var(--run);transform:translate(-2.5px,-2.5px);pointer-events:none}
.tl-now{position:absolute;top:0;bottom:0;width:0;border-left:1.5px dashed var(--run);transition:left 1s linear;pointer-events:none}
.tl-axis{display:grid;grid-template-columns:150px minmax(0,1fr);font-size:10.5px;color:var(--ink-3);margin-top:6px}
.tl-axis .ax{position:relative;height:14px}
.tl-axis .ax span{position:absolute;transform:translateX(-50%);white-space:nowrap}
.tl-foot{font-size:12px;color:var(--ink-3);margin-top:8px}
`
