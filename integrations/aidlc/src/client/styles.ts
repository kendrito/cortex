/**
 * The client's own small sheet: the header badge, the session row dot and the Plugins card, all drawn
 * outside the pane. The state dots reuse the pane sheet's chip classes (`aidlc-chip` scopes the tokens,
 * `aidlc-tdot` with a tone draws the dot), so the strip chip, the badge and the row dot are one colour.
 * Hover affordances sit inside `@media (hover: hover)` (upstream #6673).
 *
 * Text contrast (defects R2-5): the card's Save is the app's neutral primary (the `label-primary` fill with
 * `label-primary-foreground` text, as the pane's `.btn.primary`), not white on the brand blue (4.24:1), and
 * the error text is the pane's `bad-text` formula (the app's error red mixed 89% with `label-primary`), not
 * the bare error red (4.498:1 in light). Both pairs are above 4.5:1 in light and dark.
 */

export const CLIENT_CLASS = 'cortex-aidlc'
const C = CLIENT_CLASS

/**
 * The tab chip shows its whole suffix (FINAL-DESIGN 5.1: "Kit problem", "Needs you", "122/214",
 * "Implementation"). The dock kit owns that fit: the chip's root carries `data-dockkit-tab-fit`
 * (`chrome.tsx TitleView`), and the dock kit sheet (`ui-dockkit` dockkit.module.css, "A fit title") drops
 * the 170px cap for it, keeps the docked strip chip from shrinking and gives the title the 30px of the close
 * fade as end room. This sheet holds no rule for a dock kit element and no padding for the chip: a second
 * copy here doubled the close room to 60px (defects H5-1). `test/client/chip-width.spec.ts` keeps it so.
 */

/**
 * The tab body is its own stacking context (`isolation:isolate`): the pane inside it uses z-index for its
 * footer, layers and popovers, and without the isolation those would paint over host chrome that sits above
 * the body in the same context, such as the dock kit's resize corner of a floating panel (L93: the 36px pane
 * footer covered the 20px corner, so the float could not be resized). Everything the pane layers is inside
 * the body (its footer, layers, sheet, popovers and tooltip are `position:absolute` in the pane root, no pane
 * rule is `position:fixed`, and the body's `overflow:hidden` cut them already), so nothing relied on leaving it.
 */
export const BODY_CSS = `.${C}__body{position:relative;isolation:isolate;flex:1 1 auto;width:100%;height:100%;min-height:0;min-width:0;overflow:hidden}`

export const CLIENT_CSS = `
${BODY_CSS}
.${C}__title{display:inline-flex;align-items:center;gap:7px;min-width:0;white-space:nowrap}
.${C}__title svg{flex:none}
.${C}__badge{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border:0;border-radius:var(--dsw-radius-xs,6px);background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
.${C}__badge:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3a6df0);outline-offset:2px}
@media (hover:hover){ .${C}__badge:hover{background:var(--dsw-alias-fill-tsp-secondary,rgba(127,127,127,.12))} }
.${C}__rowdot{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none}
.${C}__card{display:flex;flex-direction:column;gap:14px;max-width:640px;font-size:13px}
.${C}__switchrow{display:flex;gap:10px;align-items:flex-start}
.${C}__switchrow input{margin-top:3px;width:16px;height:16px}
.${C}__field{display:flex;flex-direction:column;gap:4px}
.${C}__field input,.${C}__field select{height:30px;padding:0 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.35));background:transparent;color:inherit;font:inherit}
.${C}__group{display:flex;flex-direction:column;gap:10px;margin:0;padding:10px 12px 12px;border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.35));border-radius:8px;min-width:0}
.${C}__group legend{padding:0 4px;font-weight:600}
.${C}__muted{margin:0;color:var(--dsw-alias-label-secondary,#666);font-size:12px}
.${C}__error{margin:0;color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d33) 89%,var(--dsw-alias-label-primary,#111827));font-size:12px}
.${C}__actions{display:flex;justify-content:flex-end;align-items:center;gap:8px}
.${C}__btn{height:30px;padding:0 12px;border-radius:6px;font-size:13px;cursor:pointer;border:0;background:var(--dsw-alias-label-primary,#111827);color:var(--dsw-alias-label-primary-foreground,#fff)}
.${C}__btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3a6df0);outline-offset:2px}
.${C}__btn:disabled{opacity:.55;cursor:default}
`

const STYLE_ID = `${C}-styles`

/** Injects the client sheet into a document once. */
export function injectClientStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID) !== null) return
  const el = doc.createElement('style')
  el.id = STYLE_ID
  el.textContent = CLIENT_CSS
  doc.head.appendChild(el)
}
