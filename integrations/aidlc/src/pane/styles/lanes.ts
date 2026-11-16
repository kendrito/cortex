/**
 * Lane tree, agent rows, gate rail and the inline task detail (mockup lines 155-172 and 254-358), used
 * by the lanes components (A08b) and the inspector (A08c). Mockup vocabulary; `scopeCss` prefixes it.
 */

export const LANES_CSS = String.raw`
/* gate rail + its label row */
.railw{display:inline-flex;flex-direction:column;gap:2px;flex:none}
.rail{display:flex;gap:3px}
.rail i{width:15px;height:5px;border-radius:3px;background:var(--idle-soft);box-shadow:inset 0 0 0 .5px var(--line-2);transition:background .3s var(--ease)}
.rail i.pass{background:var(--ok);box-shadow:none}
.rail i.warn{background:var(--wait-fill);box-shadow:none}
.rail i.fail{background:var(--bad);box-shadow:none}
.rail i.running{background:var(--run);box-shadow:none;animation:pulse 1.6s ease-in-out infinite}
.rail i.waiting{background:transparent;box-shadow:inset 0 0 0 1.5px var(--wait-fill)}
.rail i.skip{background:transparent;box-shadow:inset 0 0 0 .5px var(--line-2);opacity:.6}
.rail i.unknown{background:transparent;outline:1px dashed var(--ink-3-mark);outline-offset:-1px;box-shadow:none}
.raillb{display:flex;gap:3px;opacity:0;transition:opacity .15s}
.raillb span{width:15px;font-size:8.5px;line-height:10px;color:var(--ink-3);text-align:center;letter-spacing:-.04em;overflow:visible;white-space:nowrap;display:flex;justify-content:center}
.lane-h:focus-visible .raillb,.lane-h[aria-expanded="true"] .raillb{opacity:1}
@media (hover:hover){ .lane-h:hover .raillb{opacity:1} }
/* (r2) the status word beside a rail never truncates: under 400 px the pills shrink to 10 px */
@container pane (max-width:399px){ .rail i{width:10px} .raillb{display:none} }
@container pane (max-width:359px){ .arow .el{display:none} }

/* lane tree */
.lanes{position:relative;padding:12px 16px 0}
.orchrow{display:flex;gap:12px;align-items:center;padding:6px 8px;border-radius:var(--r-group);width:100%;min-height:48px}
@media (hover:hover){ .orchrow:hover,.lane-h:hover,.arow:hover,.cl-row:hover{background:var(--surface-2)} }
.orb{width:36px;height:36px;border-radius:50%;corner-shape:round;background:var(--ink);color:var(--surface);display:grid;place-items:center;flex:none;position:relative}
.orb::after{content:"";position:absolute;inset:-4px;border-radius:50%;corner-shape:round;border:1.5px solid transparent}
.orb.s-running::after{border-top-color:var(--run);border-right-color:var(--run);animation:spin 2.2s linear infinite}
.orb.s-waiting::after{border-color:var(--wait-fill)}
.orb.s-done::after{border-color:var(--ok)}
.orb.s-paused::after{border-color:var(--idle)}
.who{font-weight:600;font-size:13px;line-height:18px}
.act{color:var(--ink-2);font-size:12.5px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block;min-width:0}
.lanebox{position:relative;margin-left:25px;padding-left:16px;border-left:1px solid var(--line-2)}
.lanebox:empty{display:none}
.lane{position:relative;padding:2px 0 4px}
.lane::before{content:"";position:absolute;left:-16px;top:22px;width:12px;height:1px;background:var(--line-2)}
.lane:last-child::after{content:"";position:absolute;left:-18px;top:23px;bottom:0;width:4px;background:var(--surface)}
.lane-h{display:flex;gap:10px;align-items:center;width:100%;padding:6px 8px;border-radius:var(--r-ctl);min-height:44px}
.lane-h .tt{flex:1;min-width:0}
.lane-h .l1{display:flex;align-items:center;gap:8px;min-width:0}
.lane-h .l1 .who{flex:1;min-width:0}
.lane-h .tt .who{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}
@container pane (min-width:480px){ .dk .lane-h .tt .who{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical} }
.dk .lane-h[aria-expanded="true"] .tt .who{white-space:normal;display:block;-webkit-line-clamp:unset;overflow:visible}
.lane-h .l2{display:flex;flex-wrap:wrap;gap:3px 9px;align-items:flex-start;margin-top:4px}
.lane-h .st{font-size:11.5px;line-height:13px;font-weight:500;white-space:normal;flex:0 1 auto;min-width:0}
.lane-h .fold{font-size:11.5px;color:var(--ink-3);white-space:nowrap}
.lanes .lane-h .fold.rsv{min-width:46px;text-align:right}
.lane-h .chev{color:var(--ink-3);transition:transform .25s var(--ease);flex:none}
.lane-h[aria-expanded="true"] .chev{transform:rotate(90deg)}
.lane-h .n{font-weight:600;margin-right:6px}
.ld{display:grid;grid-template-rows:0fr;transition:grid-template-rows .3s var(--ease)}
.ld > div{overflow:hidden;min-height:0}
.ld.open{grid-template-rows:1fr}
.ldi{padding:4px 8px 12px 44px;display:flex;flex-direction:column;gap:10px}
.agents{position:relative;margin-left:21px;padding-left:16px;border-left:1px dashed var(--line-2)}
.agents:empty{display:none}
.arow{position:relative;display:flex;gap:10px;align-items:center;padding:5px 8px;border-radius:var(--r-ctl);width:100%;min-height:40px;overflow:hidden;transition:opacity .25s}
.arow::before{content:"";position:absolute;left:-16px;top:50%;width:12px;height:1px;background:var(--line-2)}
.arow .tt{flex:1;min-width:0}
.arow .who{font-size:12.5px;line-height:17px}
.arow .l2{display:flex;gap:8px;align-items:baseline;min-width:0}
.arow .l2 .act{flex:1}
.arow .el{font-size:11.5px;color:var(--ink-3);white-space:nowrap;flex:none}
/* adversarial P6-7 (requests/A08b.md item 14): a finished or lingering row dims its disc and glyph and draws its name in ink-2;
   the activity, the failure reason and the elapsed time keep full contrast (the mockup dimmed the whole row to 50 %) */
.arow>.anode{transition:box-shadow .25s,color .25s,background .25s,opacity .25s}
.arow .nm{transition:color .25s}
.arow.s-done>.anode,.arow.s-failed.linger>.anode{opacity:.5}
.arow.s-done .nm,.arow.s-failed.linger .nm{color:var(--ink-2)}
.folding{pointer-events:none}
.more-row{display:flex;width:fit-content;align-items:center;min-height:28px;padding:2px 8px;margin:2px 0 2px 0;font-size:12px;color:var(--run-text);font-weight:500;white-space:nowrap}
.anode{width:26px;height:26px;border-radius:50%;corner-shape:round;display:grid;place-items:center;flex:none;position:relative;background:var(--surface-2);color:var(--ink-2);box-shadow:inset 0 0 0 1.5px var(--line-2);transition:box-shadow .25s,color .25s,background .25s}
.anode.s-provisioning{box-shadow:none;outline:1.5px dotted var(--run);outline-offset:-1.5px;color:var(--run-text)}
.anode.s-running{color:var(--run-text);box-shadow:inset 0 0 0 1.5px var(--run);background:var(--run-soft)}
.anode.s-done{color:var(--ok-text);box-shadow:inset 0 0 0 1.5px var(--ok);background:var(--ok-soft)}
.anode.s-failed{color:var(--bad-text);box-shadow:inset 0 0 0 1.5px var(--bad);background:var(--bad-soft)}
.anode.s-waiting{color:var(--wait);box-shadow:inset 0 0 0 1.5px var(--wait-fill);background:var(--wait-soft)}
.anode.s-paused{color:var(--ink-3);box-shadow:inset 0 0 0 1.5px var(--idle)}
.anode.s-running::after{content:"";position:absolute;inset:-3px;border-radius:50%;corner-shape:round;border:1.5px solid transparent;border-top-color:var(--run);animation:spin 1.2s linear infinite}
.anode.ripple::before{content:"";position:absolute;inset:0;border-radius:50%;corner-shape:round;animation:ripple .6s var(--ease) 1}
.swap{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.swap.fresh{animation:swapIn .22s var(--ease)}
.cl-head{display:flex;justify-content:space-between;gap:10px;padding:16px 24px 4px;font-size:12px;color:var(--ink-3)}
.cl-head b{font-weight:600;color:var(--ink-2)}
/* pane addition (adversarial P6-11): "Show all n" / "Show fewer" is a 24 px target; the negative margin keeps the head height */
.cl-head .link{display:inline-flex;align-items:center;min-height:24px;margin:-4px 0}
.cl-list{padding:0 16px}
.cl-list .lane::before,.cl-list .lane::after{display:none}
/* pane change (adversarial P6-11, FINAL-DESIGN 13): a lane header is at least 40 px tall, the compact lines too (mockup 36) */
.cl-list .lane-h{min-height:40px;padding:5px 8px}
.cl-list .ldi{padding-left:34px}
.cl-row{display:flex;align-items:center;gap:10px;width:100%;padding:6px 8px;border-radius:var(--r-ctl);font-size:12.5px;color:var(--ink-2);min-height:32px}
.cl-row .n{color:var(--ink);font-weight:600}
.cl-row .r{margin-left:auto;font-size:11.5px;color:var(--ink-3);white-space:nowrap}
.empty-line{padding:8px 24px 0 66px;font-size:12.5px;line-height:18px;color:var(--ink-3);margin:0}

/* inline task detail pieces */
.gl{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.gr{display:grid;grid-template-columns:12px auto minmax(0,1fr) auto;gap:4px 8px;align-items:center;font-size:12px;line-height:17px;padding:3px 0}
.gm{width:9px;height:9px;border-radius:50%;corner-shape:round;background:var(--idle-soft);box-shadow:inset 0 0 0 1px var(--line-2)}
.gm.pass{background:var(--ok);box-shadow:none} .gm.warn{background:var(--wait-fill);box-shadow:none} .gm.fail{background:var(--bad);box-shadow:none}
.gm.running{background:var(--run);box-shadow:none;animation:pulse 1.6s ease-in-out infinite}
.gm.waiting{background:transparent;box-shadow:inset 0 0 0 1.5px var(--wait-fill)}
.gm.skip{background:transparent;opacity:.6}
.gm.unknown{background:transparent;box-shadow:none;outline:1px dashed var(--ink-3-mark);outline-offset:-1px}
.gr .gid{font-weight:600;font-size:11.5px}
.gr .gn{color:var(--ink-2);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gr .gn em{font-style:normal;color:var(--ink-3)}
.gr .gs{font-size:11.5px;white-space:nowrap;color:var(--ink-3)}
.gr .gs.pass{color:var(--ok-text)} .gr .gs.fail{color:var(--bad-text)} .gr .gs.warn{color:var(--wait)} .gr .gs.running{color:var(--run-text)} .gr .gs.waiting{color:var(--wait)}
.stale-times .gr .gs{color:var(--ink-3) !important}
.gf{grid-column:2 / 5;margin:2px 0 4px;padding:2px 0 2px 9px;border-left:2px solid var(--bad);color:var(--ink-2);font-size:12px;line-height:17px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.gf.warn{border-left-color:var(--wait-fill)}
.gf code{font-size:11.5px;color:var(--ink-3)}
.gh{grid-column:2 / 5;color:var(--ink-3);font-size:11.5px;line-height:16px}
.fold-line{font-size:12px;line-height:17px;color:var(--ink-3)}
.facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 14px;font-size:12.5px;line-height:18px;margin:0}
.facts dt{color:var(--ink-3)}
.facts dd{margin:0;min-width:0;color:var(--ink)}
.pills{display:flex;flex-wrap:wrap;gap:4px}
.pill{display:inline-flex;align-items:center;gap:6px;min-height:24px;padding:0 9px;border-radius:999px;corner-shape:round;background:var(--surface-3);font-size:11.5px;color:var(--ink-2);white-space:nowrap}
.pill.req{background:var(--run-soft);color:var(--ink)}
.subs{display:flex;flex-direction:column;gap:5px}
.subseg{display:flex;gap:3px;align-items:center}
.subseg i{flex:1;max-width:40px;height:4px;border-radius:2px;background:var(--line-2);overflow:hidden;position:relative}
.subseg i b{position:absolute;left:0;top:0;bottom:0;background:var(--run);transition:width .4s var(--ease)}
.subseg i.full b{background:var(--ok)}
.subseg .more{font-size:11.5px;color:var(--ink-3);margin-left:4px;white-space:nowrap}
.asof{font-size:11px;color:var(--ink-3)}
`
