/**
 * Shell rules: plan track, Now card, detection strip and its popover, docked layout, facts bar and
 * footer, scroll-edge fades, kit-down desaturation and the docked layer (mockup lines 130-153, 182-252,
 * 360-373). Mockup vocabulary; `scopeCss` prefixes it.
 */

export const SHELL_CSS = String.raw`
/* plan track: equal grid, pip centred, label centred under the pip */
.track{display:grid;grid-template-columns:repeat(var(--n,9),minmax(0,1fr));position:relative;margin:0;padding:0;list-style:none}
.ph{display:flex;flex-direction:column;align-items:center;position:relative;min-width:0}
.ph::before{content:"";position:absolute;top:6px;left:-50%;right:50%;height:1.5px;background:var(--line-2);transition:background .3s var(--ease)}
.ph:first-child::before{display:none}
.ph.c-ok::before{background:var(--ok)}
.ph .pipw{width:13px;height:13px;display:grid;place-items:center;position:relative;z-index:1}
.ph .pip{width:13px;height:13px;border-radius:50%;corner-shape:round;background:var(--surface);box-shadow:inset 0 0 0 1.5px var(--line-2);position:relative;transition:background .3s var(--ease),box-shadow .3s var(--ease)}
.ph.pass .pip{background:var(--ok);box-shadow:none}
.ph.warn .pip{background:var(--wait-fill);box-shadow:none}
.ph.fail .pip{background:var(--bad);box-shadow:none}
.ph.cur .pip,.ph.checking .pip{box-shadow:inset 0 0 0 1.5px var(--run)}
.ph.cur .pip::after,.ph.checking .pip::after{content:"";position:absolute;left:4px;top:4px;width:5px;height:5px;border-radius:50%;corner-shape:round;background:var(--run)}
.ph.checking .pip::after{animation:pulse 1.6s ease-in-out infinite}
.ph.waiting .pip{width:11px;height:11px;border-radius:2px;transform:rotate(45deg);background:var(--wait-fill);box-shadow:none}
.ph.human:not(.waiting) .pip{width:11px;height:11px;border-radius:2px;transform:rotate(45deg)}
/* off: a 9 px dash in line-2 drawn ON the connector (FINAL-DESIGN 5.3): line-2 is translucent, so the dash lies on the surface colour (else it reads as a darker connector), and it sits on the connector's exact rows (pip centre 5.75 px, connector from 6 px) */
.ph.off .pip{width:9px;height:1.5px;border-radius:1px;background:var(--surface);background-image:linear-gradient(var(--line-2),var(--line-2));box-shadow:none;top:.25px}
/* pane addition (requests/A03.md item 24, FINAL-DESIGN 4.2): a gate phase behind the current one with no result draws the unknown mark, as .rail i.unknown and .gm.unknown do: no fill, a dashed 1.5 px ink-3 outline; the pip keeps the surface fill under it (not transparent), so the connectors that end at its centre stay hidden, and its connector keeps the pending line (c-ok is never set) */
.ph.unknown .pip{box-shadow:none;outline:1.5px dashed var(--ink-3-mark);outline-offset:-1.5px}
.ph .lb{font-size:11px;line-height:14px;color:var(--ink-3);white-space:nowrap;margin-top:6px;opacity:0;transition:opacity .2s;text-align:center}
.ph .gid{font-size:10.5px;line-height:12px;color:var(--ink-3);white-space:nowrap;margin-top:1px;text-align:center}
.ph.now .lb{opacity:1;color:var(--ink);font-weight:600}
/* pane addition (adversarial P6-8): a pip reached with the keyboard shows its label (the title shows only on hover), on the surface so it reads over the current phase label */
.track:not(.wide) .ph:focus-visible .lb{opacity:1;position:relative;z-index:2;background:var(--surface);padding:0 3px;border-radius:4px}
.track:not(.wide) .gid{display:none}
.track.wide .lb{opacity:1}
.track.dim{opacity:.5}

/* (r2) agent name line: role and "attempt N" never truncate; "from X" is all or nothing (swapped for a glyph) */
.nm{display:flex;flex-wrap:wrap;column-gap:5px;align-items:baseline;min-width:0}
.nm > *{flex:none;white-space:nowrap}
.nm em{font-style:normal;color:var(--ink-3);font-weight:400}
.nm .from{color:var(--run-text);font-weight:500}
.nm .hg{display:none;color:var(--run-text);align-self:center;width:14px;height:14px;place-items:center}
.nm.short .from{display:none} .nm.short .hg{display:inline-grid}

/* Now card: the only tinted card */
.nowc{border-radius:var(--r-group);background:var(--surface-2);padding:14px 16px 12px;position:relative;transition:background .3s var(--ease);display:flex;flex-direction:column}
.nowc > .nc-main{flex:1 0 auto}
/* (r4) blocks with a surface stretch it to the height being animated, so a block that shrinks never shows an empty band */
#r-camp,#rs-facts,#r-det,section[data-flip="L:camp"],section[data-flip^="L:camp~"]{display:flex;flex-direction:column}
#r-camp > div,#r-det > div,#r-det .detw{flex:1 0 auto;display:flex;flex-direction:column}
#r-camp .camp,#r-det .detect,#rs-facts .ffacts,section[data-flip="L:camp"] .camp,section[data-flip^="L:camp~"] .camp{flex:1 0 auto}
.nowc[data-kind="approval"],.nowc[data-kind="question"],.nowc[data-kind="held"]{background:var(--wait-soft)}
.nowc[data-kind="problem"]{background:var(--bad-soft)}
.nowc[data-kind="done"]{background:var(--ok-soft)}
.nowc .nc-in.fresh{animation:ncIn .32s var(--ease)}
.nc-state{display:flex;align-items:center;gap:7px;font-size:11.5px;line-height:15px;color:var(--ink-2);font-weight:500}
.nc-state .clk{margin-left:auto;color:var(--ink-3);font-weight:400}
.nc-title{font:600 14.5px/20px var(--font-display);margin:6px 0 0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.nc-detail{color:var(--ink-2);font-size:12.5px;line-height:18px;margin:4px 0 0;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.nowc[data-kind="problem"] .nc-detail,.nowc[data-kind="held"] .nc-detail,.nowc[data-kind="approval"] .nc-detail,.nowc[data-kind="question"] .nc-detail{display:block;-webkit-line-clamp:unset;overflow:visible}
/* pane change (adversarial P6-11): each reference link is a 24 px target (FINAL-DESIGN 13); the first line starts where the mockup puts it and a single link takes the mockup height */
.nc-refs{display:flex;flex-direction:column;gap:0;margin-top:6px;font-size:12px;line-height:18px}
/* (r3) document paths never truncate: they wrap at "/" (each folder or file name stays whole) */
.nc-refs .link{font:12px/18px var(--font-code);font-weight:400;white-space:normal;max-width:100%;padding:3px 0;min-height:24px}
.nc-refs .link:last-child{margin-bottom:-2px}
.nc-refs .link .seg{white-space:nowrap}
.nowc[data-kind="question"] .nc-title{display:block;-webkit-line-clamp:unset;overflow:visible}
.nc-acts{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px}
.nc-acts .link{font-size:12.5px;padding:4px 2px;min-height:24px}
.nc-fine{font-size:11.5px;line-height:15px;color:var(--ink-3);margin-top:8px}
.nc-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px;margin-top:10px;font-size:11.5px;line-height:15px;color:var(--ink-3)}
.nc-stats b{display:block;font:600 15px/20px var(--font-display);color:var(--ink)}
.nc-needs{margin-top:12px;padding-top:9px;border-top:.5px solid var(--line-2);font-size:12px;line-height:17px;color:var(--ink-3)}
.nc-needs b{color:var(--wait);font-weight:600}
.nc-note{margin-top:10px;display:flex;flex-direction:column;gap:8px}
.nc-note textarea{width:100%;resize:none;border:0;border-radius:var(--r-ctl);box-shadow:inset 0 0 0 .5px var(--line-2);background:var(--surface);color:var(--ink);font:12.5px/18px var(--font);padding:7px 10px;height:52px}
.nc-copy{display:flex;align-items:center;gap:8px;margin-top:12px;padding:6px 6px 6px 12px;border-radius:var(--r-ctl);background:var(--surface)}
.nc-copy code{flex:1;min-width:0;overflow-wrap:anywhere}
.nc-copy .btn{min-height:28px;padding:0 10px}

/* detection strip: never truncates; the sentence wraps (three lines at most) and under 400 px the actions get their own row */
.detw{container-type:inline-size;container-name:det}
.detect{display:flex;align-items:flex-start;gap:4px 10px;padding:8px 12px;border-radius:var(--r-ctl);background:var(--run-soft);font-size:12px;line-height:17px;color:var(--ink-2);position:relative}
.detect .gl{color:var(--run-text);flex:none;margin-top:1px}
.detect .tx{flex:1;min-width:0}
.detect .tx b{color:var(--ink);font-weight:600}
.detect .acts{display:flex;gap:14px;flex:none}
@container det (max-width:399px){ .detect{flex-wrap:wrap} .detect .tx{flex-basis:calc(100% - 26px)} .detect .acts{flex-basis:100%;padding-left:26px} }
.detect .acts button{min-height:24px}
.pop{position:absolute;z-index:30;right:8px;top:calc(100% + 6px);width:min(320px,calc(100% - 16px));background:var(--surface);border-radius:var(--r-ctl);box-shadow:var(--shadow);padding:12px 14px;font-size:12.5px;line-height:18px;color:var(--ink-2)}
.pop ul{margin:6px 0 0;padding-left:16px}
.pop li{margin:2px 0}
.pop .pt{color:var(--ink)}
.pop p{margin:6px 0 0}

/* docked layout */
/* pane addition: overflow clip, as on .root: the closed layer (translateX 24px) overhangs the column, and a hidden-overflow box could still be scrolled sideways by it */
.dk{position:absolute;inset:0;display:flex;flex-direction:column;overflow:hidden;overflow:clip}
.dk-scroll{flex:1;overflow:auto;scrollbar-width:thin;padding-bottom:24px}
.dk-head{padding:16px 16px 0 20px;display:flex;gap:10px;align-items:flex-start}
/* pane addition (A.8b, requests/A04.md item 26): .tt is a grid, so the settings gear sits on the title row only and the meta line spans the whole .tt (no gear: the second column is empty and 0 wide, the mockup's layout) */
.dk-head .tt{flex:1;min-width:0;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start}
.dk-head .title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dk-head .tt > .title{grid-row:1;grid-column:1}
.dk-head .tt > .meta{grid-row:2;grid-column:1 / -1}
.dk-head .tt > .set-gear{grid-row:1;grid-column:2;margin:-4px -4px -4px 10px}
.dk-track{padding:16px 20px 2px}
.dk-asof{padding:0 20px;font-size:11px;color:var(--ink-3);text-align:right}
.dk-det > div{padding:12px 16px 0}
.dk-now{padding:12px 16px 0}
.dk-camp > div{padding:12px 16px 0}
/* (r2) pinned facts bar (docked) */
.fbar{flex:none;height:36px;display:flex;align-items:center;gap:14px;padding:0 16px 0 20px;border-top:.5px solid var(--line);font-size:12px;line-height:16px;color:var(--ink-2);white-space:nowrap;background:var(--surface);position:relative;z-index:2}
.fbar[hidden]{display:none}
.fbar .ck{display:inline-flex;align-items:center;gap:6px;min-width:0}
.fbar .sp{flex:1}
.fbar button{min-height:24px}
@container pane (max-width:399px){ .fbar .ckw{display:none} .fbar{gap:10px;padding:0 12px 0 16px} }
.dk.withbar .fbar{margin-bottom:46px}
.dk.withbar .dk-scroll{padding-bottom:70px}
/* (r2) scroll edges fade while more content lies beyond them */
.fade-b{-webkit-mask-image:linear-gradient(to bottom,var(--mask) calc(100% - 20px),transparent);mask-image:linear-gradient(to bottom,var(--mask) calc(100% - 20px),transparent)}
.fade-t{-webkit-mask-image:linear-gradient(to bottom,transparent,var(--mask) 24px);mask-image:linear-gradient(to bottom,transparent,var(--mask) 24px)}
.fade-t.fade-b{-webkit-mask-image:linear-gradient(to bottom,transparent,var(--mask) 24px,var(--mask) calc(100% - 20px),transparent);mask-image:linear-gradient(to bottom,transparent,var(--mask) 24px,var(--mask) calc(100% - 20px),transparent)}

/* facts footer */
#rs-facts{padding:16px 16px 0}
.ffacts{margin:0;padding:12px 14px;border-radius:var(--r-group);background:var(--surface-2);display:grid;grid-template-columns:auto minmax(0,1fr);gap:7px 12px;font-size:12.5px;line-height:18px;color:var(--ink-2)}
.ffacts .v{color:var(--ink);text-align:right;min-width:0}
/* adversarial P6-11: the fact links and Stop campaign are 24 px targets; the -2 px margins keep the 20 px link rows of the mockup (A09-p6) */
.ffacts button{display:inline-flex;align-items:center;min-height:24px;margin:-2px 0}

/* kit-derived blocks when the kit is down */
/* adversarial P6-7: only the marks fade (rings, pips, connectors, dots, gate rail pills, gate list marks: A09-p6); kit-derived text keeps its colour, desaturated
   (luminance and so contrast kept), and the plain fact values drop from ink to ink-2 (the mockup faded the blocks to 55 %) */
.kitdown .kd{filter:saturate(.45)}
.kitdown .kd svg,.kitdown .kd .pipw,.kitdown .kd .dot,.kitdown .track.kd .ph::before,.kitdown .kd .rail,.kitdown .gl.kd .gm{opacity:.55}
.kitdown .gl.kd .gm.skip{opacity:.33}
/* the pips and connectors fade separately, so nothing may sit under a translucent pip: in kit down each connector
   ends at the pip edges (it runs from the previous pip's centre to its own). Half widths: circle 6.5 px, diamond 7 px
   (11 px square at 45 deg, 7.78 px half-diagonal less 0.83 px for the 2 px corner radius), off dash 4.5 px (it meets its line) */
.kitdown .track.kd .ph::before{left:calc(-50% + 6.5px);right:calc(50% + 6.5px)}
.kitdown .track.kd .ph.off::before{right:calc(50% + 4.5px)}
.kitdown .track.kd .ph.human::before,.kitdown .track.kd .ph.waiting::before{right:calc(50% + 7px)}
.kitdown .track.kd .ph.off+.ph::before{left:calc(-50% + 4.5px)}
.kitdown .track.kd .ph.human+.ph::before,.kitdown .track.kd .ph.waiting+.ph::before{left:calc(-50% + 7px)}
.kitdown .ffacts .v.kd,.kitdown .track.kd .ph.now .lb{color:var(--ink-2)}

/* drill-in layer (docked) */
.layer{position:absolute;inset:0;background:var(--surface);display:flex;flex-direction:column;transition:transform .28s var(--ease),opacity .28s;z-index:8}
.layer[hidden]{display:flex;transform:translateX(24px);opacity:0;pointer-events:none;visibility:hidden}
.layer-h{display:flex;align-items:center;gap:8px;padding:12px 12px 6px}
.layer-h .lt{font-size:12.5px}
.layer-b{flex:1;overflow:auto;padding:4px 20px 24px}
`
