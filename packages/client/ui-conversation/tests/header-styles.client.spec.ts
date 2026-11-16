import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/skeleton/ConversationRoot.module.css', import.meta.url)), 'utf8')

describe('conversation header geometry', () => {
  it('removes the extra tab inset only in narrow Web windows', () => {
    const narrow = /@media \(max-width: 767px\) \{([\s\S]*?)\n\}/.exec(css)?.[1]
    expect(narrow).toContain(':global(html:not([data-platform])) .tabs')
    expect(narrow).toContain('padding-left: 0')
  })

  it('widens the view tab press target without moving its 25px row', () => {
    const tab = css.match(/\.tab\s*\{([^}]*)\}/)?.[1]
    // The tab's 35px press target sits 10px above its 25px row through a negative top margin.
    expect(tab).toContain('--cortex-tab-hit-inline: 10px')
    expect(tab).toContain('min-height: 35px')
    expect(tab).toContain('margin: -10px calc(-1 * var(--cortex-tab-hit-inline)) 0')
    expect(tab).toContain('padding: 10px var(--cortex-tab-hit-inline) 9px')
  })

  it('keeps the active bar under the text, inside the widened target', () => {
    const bar = css.match(/\.tab::after\s*\{([^}]*)\}/)?.[1]
    expect(bar).toContain('right: var(--cortex-tab-hit-inline)')
    expect(bar).toContain('left: var(--cortex-tab-hit-inline)')
    expect(bar).toContain('bottom: -1px')
  })
})
