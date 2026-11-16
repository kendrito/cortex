/**
 * Plugin page narrow-window rules, asserted against the CSS text on disk.
 *
 * jsdom resolves no width media features, so this gate reads the sheet instead.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/PluginManagerPage.module.css', import.meta.url)), 'utf8')
/** Comment bodies blanked, so prose in comments is not read as a rule. */
const rules = css.replace(/\/\*[\s\S]*?\*\//g, text => ' '.repeat(text.length))

describe('plugin page touch rules', () => {
  it('uses the compact page inset below 768px', () => {
    const narrow = /@media \(max-width: 767px\) \{([\s\S]*?)\n\}/.exec(rules)?.[1]
    expect(narrow).toContain('--plugin-page-inset: 20px')
  })

  it('pads the page with the inset variable', () => {
    const page = /\n\.page \{([^}]*)\}/.exec(rules)?.[1]
    expect(page).toContain('--plugin-page-inset: clamp(24px, 4vw, 48px)')
    expect(page).toContain('padding: 0 var(--plugin-page-inset) 48px')
  })

  it('caps the registry options to the visible viewport', () => {
    const registry = /\n\.registry \{([^}]*)\}/.exec(rules)?.[1]
    expect(registry).toContain('max-width: var(--cortex-anchored-max-width, none)')
    expect(registry).toContain('max-height: var(--cortex-anchored-max-height, none)')
    expect(registry).toContain('overflow-y: auto')
  })
})
