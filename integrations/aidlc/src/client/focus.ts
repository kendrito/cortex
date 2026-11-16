/**
 * Where "Answer in chat" and "Open in chat" put the focus (FINAL-DESIGN 5.4, 5.10, 13; MASTER-PLAN E.4
 * #6650/#5609: orchestrator questions are answered in the main chat's question composer).
 */

const visible = (el: Element): boolean => (el as HTMLElement).offsetParent !== null || (el.getClientRects?.().length ?? 0) > 0

/**
 * Focus the main conversation's composer seat: the question composer when one stands in for the composer,
 * else the draft editor. Elements inside AIDLC panes are skipped. Returns whether something took focus.
 */
export function focusMainComposer(doc: Document): boolean {
  const seats = Array.from(doc.querySelectorAll('[data-conversation-region="composer"]')).filter(s => visible(s) && s.closest('.aidlc-root') === null)
  for (const seat of seats) {
    const target = seat.querySelector<HTMLElement>('[data-composer-input]')
      ?? seat.querySelector<HTMLElement>('textarea:not([disabled]), [contenteditable="true"], input:not([type="hidden"]):not([disabled]), button:not([disabled])')
    if (target !== null) { target.focus(); return true }
  }
  return false
}
