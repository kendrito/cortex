/**
 * Scroll-edge fades (FINAL-DESIGN 3.2 r1, mockup updateFades): a region that scrolls on its own fades its
 * last 20 px while more content lies beyond that edge; the mini chat also fades its top 24 px once it is
 * scrolled. One read of three scroll numbers per region; no per-frame work.
 */

const FADE_B = 'aidlc-fade-b'
const FADE_T = 'aidlc-fade-t'

/** True when more content lies below the visible part (mockup: more than 2 px). */
function moreBelow(m: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean {
  return m.scrollHeight - m.scrollTop - m.clientHeight > 2
}

export function updateFade(el: HTMLElement, topFade = false): void {
  el.classList.toggle(FADE_B, moreBelow(el))
  if (topFade) el.classList.toggle(FADE_T, el.scrollTop > 2)
}
