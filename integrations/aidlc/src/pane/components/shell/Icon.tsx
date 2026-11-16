/**
 * The pane's line icons (mockup ICON and svgI): 24 px grid, round caps, current colour, hidden from
 * screen readers. Agent glyphs use the contract's `AgentGlyph` names.
 */

import { memo } from 'react'

const PATHS = {
  plan: <path d="M5 7h14M5 12h10M5 17h7" />,
  code: <path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />,
  data: <><ellipse cx="12" cy="6" rx="7" ry="2.6" /><path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" /></>,
  test: <><path d="M9.5 3.5h5M10.5 3.5v5.5L6 17a2 2 0 0 0 1.8 3h8.4A2 2 0 0 0 18 17l-4.5-8V3.5" /><path d="M8 14h8" /></>,
  review: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
  security: <><path d="M12 3.5l7 2.8v5.2c0 4.3-3 7.6-7 9-4-1.4-7-4.7-7-9V6.3z" /><path d="M9 12l2.2 2.2L15.5 10" /></>,
  integrate: <><circle cx="6.5" cy="5.5" r="2" /><circle cx="6.5" cy="18.5" r="2" /><circle cx="17.5" cy="12" r="2" /><path d="M6.5 7.5v9M6.5 9c0 2.6 3 3 9 3" /></>,
  translate: <path d="M4 8.5h13.5L14.5 5.5M20 15.5H6.5l3 3" />,
  orch: <><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="7.5" strokeDasharray="2.6 3.2" /></>,
  back: <path d="M15 5l-7 7 7 7" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  chev: <path d="M9 6l6 6-6 6" />,
  down: <path d="M6 9l6 6 6-6" />,
  up: <path d="M6 15l6-6 6 6" />,
  handoff: <><path d="M4.5 16.5V13a4 4 0 0 1 4-4h11" /><path d="M15.5 5l4 4-4 4" /></>,
  swap: <path d="M4 8.5h13.5L14.5 5.5M20 15.5H6.5l3 3" />,
  /* pane addition (the per-repo settings gear, MASTER-PLAN A.8b; no mockup counterpart): eight teeth, hub */
  gear: <><path d="M10.16 5.14L10.69 2.69L13.31 2.69L13.84 5.14A7.1 7.1 0 0 1 15.55 5.85L17.66 4.49L19.51 6.34L18.15 8.45A7.1 7.1 0 0 1 18.86 10.16L21.31 10.69L21.31 13.31L18.86 13.84A7.1 7.1 0 0 1 18.15 15.55L19.51 17.66L17.66 19.51L15.55 18.15A7.1 7.1 0 0 1 13.84 18.86L13.31 21.31L10.69 21.31L10.16 18.86A7.1 7.1 0 0 1 8.45 18.15L6.34 19.51L4.49 17.66L5.85 15.55A7.1 7.1 0 0 1 5.14 13.84L2.69 13.31L2.69 10.69L5.14 10.16A7.1 7.1 0 0 1 5.85 8.45L4.49 6.34L6.34 4.49L8.45 5.85A7.1 7.1 0 0 1 10.16 5.14z" /><circle cx="12" cy="12" r="2.8" /></>,
} as const

export type IconName = keyof typeof PATHS

export interface IconProps { name: IconName; size?: number; sw?: number; className?: string }

/** mockup svgI(name, size = 14, sw = 1.7) */
export const Icon = memo(function Icon({ name, size = 14, sw = 1.7, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {PATHS[name]}
    </svg>
  )
})

/** The empty-state glyph of "Set up AIDLC" (mockup GLYPH). */
export const Glyph = memo(function Glyph() {
  return (
    <svg className="aidlc-glyph" viewBox="0 0 88 88" fill="none" aria-hidden="true">
      <ellipse cx="44" cy="44" rx="40" ry="26" stroke="var(--aidlc-orbit)" strokeDasharray="1 5" strokeLinecap="round" />
      <ellipse cx="44" cy="44" rx="24" ry="15" stroke="var(--aidlc-orbit)" strokeDasharray="1 5" strokeLinecap="round" />
      <circle cx="44" cy="44" r="9" fill="var(--aidlc-ink)" />
      <circle cx="74" cy="31" r="4" fill="none" stroke="var(--aidlc-line-2)" strokeWidth="1.5" />
      <circle cx="17" cy="57" r="4" fill="none" stroke="var(--aidlc-line-2)" strokeWidth="1.5" />
      <circle cx="64" cy="66" r="3" fill="none" stroke="var(--aidlc-line-2)" strokeWidth="1.5" />
    </svg>
  )
})
