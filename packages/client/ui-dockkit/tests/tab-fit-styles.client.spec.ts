/**
 * Fit titles, asserted against dockkit.module.css on disk (jsdom computes no
 * `:has()` layout): a title whose root carries `data-dockkit-tab-fit` lifts the
 * chip cap in the strip and the floating header, never shrinks in the docked
 * strip only, and keeps the close fade's 30px as end room while its strip chip
 * has a close.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

// Comments are stripped so a rule's captured selector is exactly its selector.
const css = readFileSync(resolve(import.meta.dirname, '../src/components/dockkit.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')

/** The sheet's rules as `[selector, body]` in source order. */
const rules = [...css.matchAll(/(?<sel>[^{}]+)\{(?<body>[^{}]*)\}/g)]
  .map(match => [match.groups!['sel']!.trim().replace(/\s+/g, ' '), match.groups!['body']!.trim()] as const)

function body(selector: string): string | undefined {
  return rules.find(([sel]) => sel === selector)?.[1]
}

it("lifts the 170px cap for a fit title's strip chip and floating header alike", () => {
  expect(body('.tab')).toContain('max-width: 170px;')
  expect(body('.tab:has(> .tabTitle [data-dockkit-tab-fit])')).toBe('max-width: none;')
})

it('keeps the docked strip fit chip at its natural width but lets a floating header shrink', () => {
  expect(body('.tab:not(.floatTitle):has(> .tabTitle [data-dockkit-tab-fit])')).toBe('flex-shrink: 0;')
  expect(body('.floatTitle')).toContain('flex: 0 1 auto;')
  expect(rules.some(([sel, rule]) => sel.includes('data-dockkit-tab-fit') && !sel.includes(':not(.floatTitle)') && rule.includes('flex'))).toBe(false)
})

it('gives a fit title the close fade as end room only while its strip chip has a close', () => {
  const room = body('.tab:not(.floatTitle):has(> .tabTitle [data-dockkit-tab-fit]):has(.tabClose) > .tabTitle')
  expect(room).toBe('padding-inline-end: 30px;')
  // The room equals where the close fade starts, so the text ends at the fade.
  expect(body('.tab:not(.floatTitle):hover .tabTitle, .tab:not(.floatTitle):focus-within .tabTitle, .tabActive .tabTitle'))
    .toContain('black calc(100% - 30px)')
})
