/**
 * Mini chat (A21), translation campaign (A08d), whole-pane states and the toast (mockup lines 567-704).
 * Mockup vocabulary; `scopeCss` prefixes it.
 */

export const CHAT_CSS = String.raw`
/* mini chat */
.mchat{flex:0 1 clamp(200px,32%,300px);min-height:200px;display:flex;flex-direction:column;border-top:.5px solid var(--line);background:var(--surface-2);position:relative}
.mchat.min{flex-basis:46px;min-height:46px}
.mchat-h{display:flex;align-items:center;gap:9px;padding:0 10px 0 14px;height:40px;flex:none;font-size:12.5px}
.mchat.min .mchat-h{height:46px}
.mchat-h .who{font-size:12.5px}
.mchat-h .last{flex:1;min-width:0;color:var(--ink-2);display:none}
.mchat.min .mchat-h .last{display:block}
.mchat.min .mchat-h .stw{display:none}
.mchat-h .sp{flex:1}
.mchat.min .mchat-h .sp{display:none}
.unread{width:7px;height:7px;border-radius:50%;corner-shape:round;background:var(--run);display:none;flex:none}
.mchat.min .unread.on{display:block}
.orb.sm{width:22px;height:22px}
.orb.sm::after{inset:-3px}
.mchat-bw{flex:1;min-height:0;position:relative}
.mchat-b{position:absolute;inset:0;overflow:auto;padding:12px 16px 8px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;line-height:18px;scrollbar-width:thin}
.mchat.min .mchat-bw,.mchat.min .mchat-f{display:none}
.cm-you{align-self:flex-end;background:var(--surface);box-shadow:var(--shadow-soft);padding:6px 11px;border-radius:14px 14px 4px 14px;max-width:86%}
.cm-you .q{display:block;font-size:11px;color:var(--ink-3);margin-top:2px;text-align:right}
.cm-orch{color:var(--ink)}
.cm-orch.old{color:var(--ink-2)}
.cm-tool{display:flex;gap:7px;align-items:center;color:var(--ink-3);font-size:11.5px}
.cm-tool i{width:5px;height:5px;border-radius:50%;background:var(--ok)}
.caret{display:inline-block;width:6px;height:13px;margin-left:2px;vertical-align:-2px;background:var(--run);border-radius:1px;animation:blink 1s steps(2) infinite}
.jump{position:absolute;left:50%;bottom:6px;transform:translateX(-50%);background:var(--surface);box-shadow:var(--shadow);color:var(--ink-2);font-size:11.5px;padding:3px 12px;border-radius:999px;corner-shape:round;min-height:24px;display:none;text-align:center}
.jump.on{display:block}
.mchat-f{padding:6px 12px 10px;flex:none}
.mchat-in{display:flex;align-items:flex-end;gap:8px;background:var(--surface);border-radius:20px;box-shadow:var(--shadow-soft);padding:5px 5px 5px 14px}
.mchat-in textarea{flex:1;border:0;outline:0;resize:none;background:transparent;color:var(--ink);font:13px/19px var(--font);height:28px;max-height:103px;padding:4px 0;overflow-y:auto}
.mchat-in textarea::placeholder{color:var(--ink-3)}
.mchat-hint{font-size:11px;color:var(--ink-3);margin:5px 4px 0}
.send{width:28px;height:28px;border-radius:50%;corner-shape:round;background:var(--ink);color:var(--surface);display:grid;place-items:center;flex:none}
.send:disabled{opacity:.3}
/* narrow full screen: chat bar pinned, opens as a sheet */
.mchat.sheet{position:absolute;left:0;right:0;bottom:0;z-index:15;height:60%;min-height:0;box-shadow:var(--shadow);border-radius:var(--r-group) var(--r-group) 0 0}
.mchat.sheet.min{height:46px;border-radius:0}
/* pane addition (live content only, requests/A21.md item 3; the mockup has none of this markup): tool row dots for a running or failed call, the compact approval or question row, links at the text size, inline code in messages */
.cm-tool i{flex:none}
.cm-tool i.run{background:var(--run)}
.cm-tool i.bad{background:var(--bad)}
.cm-tool i.wait{background:var(--wait-fill)}
.cm-ask{color:var(--ink-2);font-size:12px;line-height:17px}
.cm-ask .t{flex:1;min-width:0}
.cm-ask .link,.cm-orch .link,.cm-you .link,.mchat-hint .link{font-size:inherit}
.cm-orch code,.cm-you code{font-size:11.5px;background:var(--surface-3);padding:0 4px;border-radius:4px}
/* pane addition (adversarial P6-12, requests/A21.md item 30; FINAL-DESIGN 2 focus ring): the chat field keeps the mockup outline:0, so the pill draws the ring while the field has focus (outlines follow its 20 px radius; no size or layout change). :has(textarea:focus-visible), not :focus-within, so a focused send button keeps its own ring only */
.mchat-in:has(textarea:focus-visible){outline:2px solid var(--run);outline-offset:2px}
`

export const CAMPAIGN_CSS = String.raw`
/* translation campaign */
.camp{border-radius:var(--r-group);background:var(--surface-2);padding:14px 14px 12px}
.dk-camp{padding:12px 16px 0}
.camp .pairl{display:flex;flex-wrap:wrap;gap:2px 8px;align-items:baseline;font-size:12px;color:var(--ink-3)}
.camp .pairl b{font-size:13px;color:var(--ink);font-weight:600}
.camp .pairl .stg{margin-left:auto;color:var(--run-text);font-weight:500}
.camp .big{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:2px 10px;margin:10px 0 8px}
.camp .big b{font:600 22px/26px var(--font-display);letter-spacing:-.015em;white-space:nowrap}
.camp .big b small{font-size:13px;color:var(--ink-3);font-weight:400;letter-spacing:0}
.camp .big span{font-size:11.5px;color:var(--ink-3);white-space:nowrap}
.camp .sent{font-size:12.5px;line-height:18px;color:var(--ink-2);margin:10px 0 2px}
.segbar{display:flex;height:6px;border-radius:3px;overflow:hidden;background:var(--idle-soft);gap:1px}
.segbar i{display:block;height:100%;transition:flex-grow .5s var(--ease);flex-basis:0}
.k-int{background:var(--ok)} .k-ver{background:color-mix(in srgb,var(--ok) 55%,transparent)} .k-prog{background:var(--run)} .k-cap{background:var(--idle)} .k-park{background:var(--wait-fill)} .k-fail{background:var(--bad)} .k-que{background:var(--idle-soft);box-shadow:inset 0 0 0 .5px var(--line-2)}
/* pane addition (contract unit state stale, not in the mockup): queued again because its source changed, the queued look with a wait outline */
.k-stale{background:var(--idle-soft);box-shadow:inset 0 0 0 1px var(--wait-fill)}
.legend{display:flex;flex-wrap:wrap;gap:4px 10px;font-size:11px;line-height:15px;color:var(--ink-3);margin-top:7px}
.legend span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.legend i{width:8px;height:8px;border-radius:2px;display:inline-block}
.wafer{display:flex;flex-direction:column;gap:6px;margin-top:12px}
.wrow{display:grid;grid-template-columns:62px minmax(0,1fr) 34px;gap:8px;align-items:start}
.wrow .wn{font:11.5px/14px var(--font-code);color:var(--ink-2);padding-top:0}
.wrow .wp{font-size:11px;line-height:14px;color:var(--ink-3);text-align:right}
.cells{display:flex;flex-wrap:wrap;gap:2px}
.cells button{width:8px;height:8px;border-radius:2px;background:transparent;box-shadow:inset 0 0 0 .5px var(--line-2);transition:background .35s var(--ease),box-shadow .35s;padding:0;position:relative}
.cells button::after{content:"";position:absolute;inset:-2px}
.cells button.captured{background:var(--idle);box-shadow:none}
.cells button.translating,.cells button.compiling{background:color-mix(in srgb,var(--run) 60%,transparent);box-shadow:none}
.cells button.equivalence,.cells button.reviewing{background:var(--run);box-shadow:none}
.cells button.verified{background:color-mix(in srgb,var(--ok) 55%,transparent);box-shadow:none}
.cells button.integrated{background:var(--ok);box-shadow:none}
.cells button.failed{background:var(--bad);box-shadow:none}
.cells button.parked{background:repeating-linear-gradient(135deg,var(--wait-fill) 0 1px,transparent 1px 3px);box-shadow:inset 0 0 0 1px var(--wait-fill)}
.cells button.sel{outline:2px solid var(--run);outline-offset:1px}
/* grouped wafer (above 600 units): a cell stands for a fixed group, the row is the button */
button.wrow{width:100%;padding:3px 4px;margin:-3px -4px;border-radius:6px;text-align:left}
@media (hover:hover){ button.wrow:hover{background:var(--surface-3)} }
.cells i{width:8px;height:8px;border-radius:2px;background:transparent;box-shadow:inset 0 0 0 .5px var(--line-2);display:block}
.cells i.captured{background:var(--idle);box-shadow:none}
.cells i.translating,.cells i.compiling{background:color-mix(in srgb,var(--run) 60%,transparent);box-shadow:none}
.cells i.equivalence,.cells i.reviewing{background:var(--run);box-shadow:none}
.cells i.verified{background:color-mix(in srgb,var(--ok) 55%,transparent);box-shadow:none}
.cells i.integrated{background:var(--ok);box-shadow:none}
.cells i.failed{background:var(--bad);box-shadow:none}
.cells i.parked{background:repeating-linear-gradient(135deg,var(--wait-fill) 0 1px,transparent 1px 3px);box-shadow:inset 0 0 0 1px var(--wait-fill)}
.cells button.stale,.cells i.stale{box-shadow:inset 0 0 0 1px var(--wait-fill)}
.wscale{font-size:11px;color:var(--ink-3);margin-top:6px}
.evid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
.fs-left .evid{grid-template-columns:1fr}
.ev{border-radius:var(--r-ctl);background:var(--surface);padding:10px 12px}
.ev .k{font-size:11.5px;color:var(--ink-3)}
.ev .v{font:600 15px/20px var(--font-display);margin-top:1px}
.ev .v small{font-size:12px;color:var(--ink-3);font-weight:400}
.ev .d{font-size:11.5px;color:var(--ink-2);line-height:16px;margin-top:2px}
.ev .d.tone-bad{color:var(--bad-text)}
.budget{display:flex;gap:3px;margin-top:5px}
.budget i{flex:1;height:5px;border-radius:2px;background:var(--idle-soft);box-shadow:inset 0 0 0 .5px var(--line-2)}
.budget i.on{background:var(--wait-fill);box-shadow:none}
.urow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 10px;padding:8px 10px;border-radius:var(--r-ctl);width:100%;min-height:40px}
@media (hover:hover){ .urow:hover{background:var(--surface-2)} }
/* (r3) unit names and parked reasons wrap; they are never cut */
.urow .u{font:12px/17px var(--font-code);color:var(--ink);white-space:normal;overflow-wrap:anywhere;min-width:0}
.urow .s{font-size:12px;line-height:17px;color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;grid-column:1 / 3}
/* (L5-aw1) a long unbroken token (a schema path, a file path) breaks anywhere: never cut, never a sideways scrollbar */
.urow .s.wrap{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere;min-width:0}
.more-fl{display:flex;width:fit-content;align-items:center;min-height:28px;margin:2px 10px 0;font-size:12px;color:var(--run-text);font-weight:500;white-space:nowrap}
.urow .s.bad{color:var(--bad-text)}
.urow .ag{font-size:11.5px;color:var(--ink-3);white-space:nowrap}
.ut{display:inline-flex;flex-direction:column;gap:2px}
.ut .dots{display:flex;gap:3px}
.ut .dots i{width:10px;height:10px;border-radius:50%;corner-shape:round;background:var(--idle-soft);box-shadow:inset 0 0 0 .5px var(--line-2)}
.ut .dots i.pass{background:var(--ok);box-shadow:none}
.ut .dots i.running{background:var(--run);box-shadow:none;animation:pulse 1.6s infinite}
.ut .dots i.fail{background:var(--bad);box-shadow:none}
.ut .dots i.waiting{box-shadow:inset 0 0 0 1.5px var(--wait-fill);background:transparent}
.ut .lbs{display:flex;gap:3px;opacity:0;transition:opacity .15s}
.ut .lbs span{width:10px;font-size:8.5px;line-height:9px;color:var(--ink-3);display:flex;justify-content:center;white-space:nowrap}
.urow:focus-visible .ut .lbs,.ut.lab .lbs{opacity:1}
@media (hover:hover){ .urow:hover .ut .lbs{opacity:1} }
.ut.big .dots i{width:14px;height:14px}
.ut.big .lbs span{width:14px;font-size:9.5px;line-height:11px}
.ut.big .dots,.ut.big .lbs{gap:12px}
`

export const STATES_CSS = String.raw`
/* whole-pane states: one column, max 520 px, centred both ways (r3) */
.empty{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:32px 32px;overflow:auto}
.empty-in{width:100%;max-width:520px;display:flex;flex-direction:column;gap:12px}
.empty:not(.fs-load) .empty-in{max-width:440px}
.empty .empty-in p,.empty .empty-in .eg{max-width:none}
.fs-load .empty-in{gap:0}
.fs-load .title{font-size:18px;line-height:24px}
/* (r3) paused: every task keeps its status word, without the pulse and in ink-2 (9.6) */
.is-paused .rail i.running,.is-paused .gm.running,.is-paused .ut .dots i.running,.is-paused .ringrun{animation:none !important}
.empty .glyph{width:88px;height:88px;margin-bottom:6px}
.empty h2{font:600 18px/24px var(--font-display);margin:0}
.empty p{margin:0;color:var(--ink-2);max-width:44ch;line-height:19px}
.empty .eg{font-size:12.5px;color:var(--ink-2);border-left:1.5px solid var(--line-2);padding-left:12px;max-width:44ch}
.empty .acts{display:flex;gap:8px;margin-top:4px;flex-wrap:wrap;align-items:center}
/* pane addition (adversarial P6-11): "Turn on now" is a 24 px target; the negative margin keeps the row height */
.empty .acts .link{display:inline-flex;align-items:center;min-height:24px;margin:-3px 0}
.empty code{background:var(--surface-3);padding:1px 6px;border-radius:6px}
.empty .note{font-size:12px}
.empty .offtrack{margin-bottom:6px}

.toast{position:absolute;left:50%;bottom:18px;transform:translate(-50%,8px);background:var(--ink);color:var(--surface);padding:8px 14px;border-radius:999px;corner-shape:round;font-size:12.5px;opacity:0;transition:opacity .25s,transform .25s var(--ease);pointer-events:none;z-index:40;white-space:nowrap}
.toast.on{opacity:1;transform:translate(-50%,0)}
`

/**
 * The per-repo settings layer (owner addition, MASTER-PLAN A.8b; no mockup counterpart, a DEVIATIONS line):
 * the docked drill-in layer's pattern (slide 24 px, 280 ms, from `.layer`), a 480 px sheet at the right
 * edge from 640 px of pane width, the setup card's preset line and the header gear. Tokens, the mockup's
 * type scale and its control shapes (the view switch's segments, the ghost and primary buttons).
 *
 * Live scenario L1-av1: the shared `.layer` fades the whole layer, so a picture taken while it opened showed
 * the setup card through the half-faded sheet (its button black came out 51 % white). The settings sheet is
 * therefore opaque from its first frame (`opacity` 1 in both states, the pane surface, which is opaque in
 * every theme: contrast.spec), only its header, body and footer fade, and the pane beside the 480 px sheet
 * is dimmed with the theme mask (`scrim`) by a spread shadow the root clips: no extra element, nothing more
 * to make inert, no per-frame work.
 */
export const SETTINGS_CSS = String.raw`
/* per-repo settings layer: an opaque sheet that slides; only its contents fade; the pane beside it is dimmed */
.layer.settings{z-index:25;opacity:1;background:var(--surface);box-shadow:0 0 0 100vmax var(--scrim);transition:transform .28s var(--ease),box-shadow .28s}
.layer.settings[hidden]{opacity:1;box-shadow:0 0 0 100vmax transparent}
.layer.settings>*{transition:opacity .28s}
.layer.settings[hidden]>*{opacity:0}
.settings .layer-h{padding:12px 12px 8px;border-bottom:.5px solid var(--line)}
.set-t{margin:0;font:600 13px/18px var(--font);color:var(--ink);min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@container pane (min-width:640px){
  .layer.settings{left:auto;width:480px;box-shadow:var(--shadow),0 0 0 100vmax var(--scrim)}
  .layer.settings[hidden]{box-shadow:var(--shadow),0 0 0 100vmax transparent}
}
.set-b{flex:1;min-height:0;overflow:auto;scrollbar-width:thin;padding:14px 20px 24px;display:flex;flex-direction:column;gap:22px}
.set-wait{margin:0;font-size:12.5px;line-height:18px}
.set-sec{display:flex;flex-direction:column;gap:8px;min-width:0}
.set-h{font-size:12px;line-height:16px;color:var(--ink-3);font-weight:500;margin:0;display:flex;justify-content:space-between;gap:10px;align-items:baseline}
/* (adversarial P6-11) a 24 px target; the -4 px margins keep the 16 px heading row, so the layer does not move when the link shows (A09-p6) */
.set-h .link{font-size:12px;min-height:24px;margin:-4px 0;display:inline-flex;align-items:center}
.set-h .hl{display:inline-flex;align-items:center;gap:6px}
.set-presets{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
@container pane (max-width:359px){ .set-presets{grid-template-columns:minmax(0,1fr)} }
.set-card{position:relative;display:flex;flex-direction:column;gap:3px;padding:10px 12px 11px;border-radius:var(--r-ctl);box-shadow:inset 0 0 0 .5px var(--line-2);min-width:0;cursor:pointer;transition:box-shadow .2s var(--ease),background .2s var(--ease)}
.set-card input,.set-seg input{appearance:none;-webkit-appearance:none;position:absolute;inset:0;margin:0;border:0;border-radius:inherit;background:none;cursor:inherit}
.set-card b{font-weight:600;font-size:13px;line-height:18px;color:var(--ink)}
.set-card span{font-size:11.5px;line-height:15px;color:var(--ink-3)}
.set-card .set-why{color:var(--ink-2)}
.set-card.on{background:var(--surface-2);box-shadow:inset 0 0 0 1.5px var(--run)}
.set-card.dis{cursor:default}
.set-card.dis b,.set-card.dis span:not(.set-why){opacity:.55}
.set-opts{display:flex;flex-direction:column;gap:2px}
.set-opt{display:flex;align-items:flex-start;gap:9px;padding:4px 0;font-size:12.5px;line-height:18px;color:var(--ink);cursor:pointer;min-width:0}
.set-opt input,.set-chk input{flex:none;margin:2px 0 0;width:14px;height:14px;accent-color:var(--ink);cursor:inherit}
.set-opt .ot{display:flex;flex-direction:column;min-width:0}
.set-opt.dis{cursor:default;color:var(--ink-3)}
.set-help{font-size:11.5px;line-height:15px;color:var(--ink-3)}
.set-help.ro{color:var(--ink-2)}
.set-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px;min-height:30px}
.set-row .set-help{flex-basis:100%}
.set-l{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;line-height:18px;color:var(--ink);min-width:0}
.set-dot{width:6px;height:6px;border-radius:50%;corner-shape:round;background:var(--run);flex:none}
.set-seg{display:inline-flex;gap:2px;padding:2px;border-radius:var(--r-sm);background:var(--surface-2);box-shadow:inset 0 0 0 .5px var(--line);flex:none}
.set-seg label{position:relative;display:inline-flex;align-items:center;justify-content:center;min-height:24px;min-width:62px;padding:3px 10px;border-radius:6px;font-size:12px;line-height:16px;color:var(--ink-2);cursor:pointer;transition:background .2s var(--ease),color .2s var(--ease)}
.set-seg label.on{background:var(--surface);color:var(--ink);box-shadow:var(--shadow-soft)}
.set-seg label.dis{cursor:default;opacity:.55}
.set-grp{display:flex;flex-direction:column;gap:4px;min-width:0}
.set-grp + .set-grp{margin-top:6px}
.set-chks{display:flex;flex-wrap:wrap;gap:0 16px}
.set-chk{display:inline-flex;align-items:center;gap:8px;min-height:28px;font-size:12.5px;line-height:18px;color:var(--ink);cursor:pointer}
.set-chk input{margin:0}
.set-in{width:100%;border:0;border-radius:var(--r-ctl);box-shadow:inset 0 0 0 .5px var(--line-2);background:var(--surface);color:var(--ink);font:12.5px/18px var(--font);padding:6px 10px;min-height:32px}
.set-in.code{font:12px/18px var(--font-code)}
.set-in[readonly],.set-in:disabled{background:var(--surface-2);color:var(--ink-2)}
.set-fixed{margin:0;display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:17px}
.set-fixed div{display:flex;justify-content:space-between;gap:12px;min-width:0}
.set-fixed dt{color:var(--ink-2);flex:none}
.set-fixed dd{margin:0;text-align:right;min-width:0;overflow-wrap:anywhere;font:11.5px/17px var(--font-code);color:var(--ink)}
.set-err{margin:0;padding:8px 12px;border-radius:var(--r-ctl);background:var(--bad-soft);color:var(--ink);font-size:12px;line-height:17px;display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline}
/* adversarial P6-11: "Try again" is a 24 px target; the negative margin keeps the 17 px line */
.set-err .link{font-size:12px;display:inline-flex;align-items:center;min-height:24px;margin:-3.5px 0}
.set-q{padding:14px 16px;border-radius:var(--r-group);background:var(--wait-soft);display:flex;flex-direction:column;gap:8px}
.set-q h3{font:600 14.5px/20px var(--font-display);margin:0}
.set-q ul{margin:0;padding-left:18px;font-size:12.5px;line-height:18px;color:var(--ink-2)}
.set-q li{margin:2px 0}
.set-f{flex:none;border-top:.5px solid var(--line);padding:10px 16px 14px 20px;display:flex;flex-direction:column;gap:6px;background:var(--surface)}
.set-f p{margin:0;font-size:11.5px;line-height:15px;color:var(--ink-3)}
.set-f .acts{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
.set-gear{margin:-4px -4px 0 0}
@media (hover:hover){
  .set-card:not(.on):not(.dis):hover{background:var(--surface-2)}
  .set-seg label:not(.on):not(.dis):hover{color:var(--ink)}
}
/* the setup card's preset line ("Preset: Light", Change); the name keeps its line until the read is in */
.empty .preset{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;font-size:12.5px;line-height:18px;color:var(--ink-2);min-height:18px}
.empty .preset b{color:var(--ink);font-weight:600}
.empty .preset .pl.wait{visibility:hidden}
/* adversarial P6-11: "Change" is a 24 px target; the negative margin keeps the 18 px line */
.empty .preset .link{display:inline-flex;align-items:center;min-height:24px;margin:-3px 0}
`
