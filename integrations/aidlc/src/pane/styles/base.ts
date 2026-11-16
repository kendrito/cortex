/**
 * Base and shared rules (mockup `<style>` lines 55-65 and "shared", lines 114-128), in the mockup's
 * vocabulary; `scopeCss` prefixes them. Element rules are scoped to the pane root (`.root`), so the
 * sheet never restyles the host. Hover affordances sit inside `@media (hover: hover)` (upstream #6673).
 */

export const BASE_CSS = String.raw`
/* pane addition: overflow clip (hidden where clip is unknown) makes the root no scroll container, so no focus, scroll into view or test click can shift the whole pane sideways into the hidden layer overhang (A09-p3 campaign-stopped) */
.root{position:absolute;inset:0;overflow:hidden;overflow:clip;background:var(--surface);color:var(--ink);font:13px/19px var(--font);font-feature-settings:"tnum" 1;-webkit-font-smoothing:antialiased;text-align:left;container-type:inline-size;container-name:pane}
/* element rules keep the mockup's specificity (:where adds none), so every class rule still wins over them */
:where(.root),:where(.root) *,:where(.root) *::before,:where(.root) *::after{box-sizing:border-box}
:where(.root) button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;text-align:left}
:where(.root) button:disabled{cursor:default}
:where(.root) :focus-visible{outline:2px solid var(--run);outline-offset:2px;border-radius:6px}
:where(.root) svg{display:block}
:where(.root) code,:where(.root) .code{font:12px/17px var(--font-code)}
.sr{position:absolute !important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.ell{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.muted{color:var(--ink-3)}

/* shared */
.title{font:600 16px/22px var(--font-display);letter-spacing:-.005em;margin:0}
.meta{color:var(--ink-3);font-size:11.5px;line-height:15px;margin:2px 0 0}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;corner-shape:round;background:var(--idle);flex:none}
.dot.run{background:var(--run)} .dot.ok{background:var(--ok)} .dot.bad{background:var(--bad)} .dot.wait{background:var(--wait-fill)} .dot.idle{background:var(--idle)}
.link{color:var(--run-text);font-weight:500}
.btn{min-height:32px;padding:0 14px;border-radius:var(--r-ctl);font-weight:500;font-size:13px;display:inline-flex;align-items:center;gap:6px;text-align:center}
.btn.primary{background:var(--ink);color:var(--surface)}
.btn.ghost{color:var(--ink-2);box-shadow:inset 0 0 0 .5px var(--line-2)}
.btn:disabled{opacity:.45}
.iconbtn{min-width:30px;height:30px;display:grid;place-items:center;border-radius:var(--r-sm);color:var(--ink-2);flex:none}
.iconbtn.sm{min-width:26px;height:26px}
@media (hover:hover){
  .link:hover{text-decoration:underline dotted;text-underline-offset:3px}
  .btn.ghost:hover{background:var(--surface-3)}
  .iconbtn:hover{background:var(--surface-3)}
}
.tone-run{color:var(--run-text)} .tone-ok{color:var(--ok-text)} .tone-bad{color:var(--bad-text)} .tone-wait{color:var(--wait)} .tone-idle{color:var(--ink-3)}
.tone-ink2{color:var(--ink-2)}
.h-sec{font-size:12px;line-height:16px;color:var(--ink-3);font-weight:500;margin:0;display:flex;justify-content:space-between;gap:10px;align-items:baseline}
.h-sec b{color:var(--ink-2);font-weight:600}

@keyframes pulse{50%{opacity:.45}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes ncIn{from{opacity:0;transform:translateY(3px)}}
@keyframes swapIn{from{opacity:0;transform:translateY(3px)}}
@keyframes ripple{from{box-shadow:0 0 0 0 var(--bad)}to{box-shadow:0 0 0 10px transparent}}
@keyframes draw{to{stroke-dashoffset:0}}
@keyframes blink{50%{opacity:0}}

/* tab chip dot (host dock strip, sidebar.right.pane.tab.title): drawn outside the pane root */
.chip{display:inline-flex;align-items:center;gap:7px}
.tdot{width:7px;height:7px;border-radius:50%;corner-shape:round;display:none;flex:none}
.tdot.on{display:inline-block}
.tdot.run{background:var(--run)} .tdot.wait{background:var(--wait-fill);box-shadow:0 0 0 3px var(--wait-soft)} .tdot.bad{background:var(--bad)} .tdot.idle{background:var(--idle)} .tdot.ok{background:var(--ok)}
.chip .live{color:var(--ink-3)}
`

/**
 * Reduced motion (FINAL-DESIGN 10): every transition and animation is off, from the OS setting or from the
 * host flag (`PaneInput.host.reducedMotion`, which sets `data-reduced` on the root). Last in the sheet.
 */
export const REDUCED_CSS = String.raw`
@media (prefers-reduced-motion: reduce){
  .root *,.root *::before,.root *::after{animation:none !important;transition:none !important}
}
.root[data-reduced] *,.root[data-reduced] *::before,.root[data-reduced] *::after{animation:none !important;transition:none !important}
`
