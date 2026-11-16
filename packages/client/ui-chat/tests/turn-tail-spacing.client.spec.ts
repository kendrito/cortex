/** CSS checks for the completed-turn footer's content spacing. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/client/chat/${name}`, import.meta.url)), 'utf8')

describe('completed-turn spacing', () => {
  it('combines the flow and footer offsets around turn-tail content', () => {
    expect(read('ChatView.module.css')).toMatch(/margin-top:\s*var\(--cortex-chat-flow-gap, 4px\)/)
    const tail = read('TurnTailNodeView.module.css')
    expect(tail).toMatch(/\.root\s*\{[^}]*gap:\s*16px/s)
    expect(tail).toMatch(/\.actions\s*\{[^}]*margin-top:\s*4px/s)
  })

  it('keeps process rows inside and outside a group on the same gap', () => {
    const group = read('ChatGroupSeat.module.css')
    expect(group).toMatch(/\.body \{[^}]*--cortex-chat-flow-gap: 4px;/s)
    expect(group).toMatch(/margin-top:\s*var\(--cortex-chat-flow-gap, 4px\)/)
  })

  it('keeps multi-reasoning rows on the process-row rhythm', () => {
    const assistant = read('AssistantMarkdown.module.css')
    expect(assistant).toMatch(/\.body \{[^}]*--cortex-assistant-block-gap: 16px;[^}]*gap: var\(--cortex-assistant-block-gap\)/s)
    expect(assistant).toMatch(/\[data-chat-group-part="reasoning"\]\) \.body \{\s*--cortex-assistant-block-gap: 4px;/)
    expect(assistant).toMatch(/margin-bottom: calc\(-1 \* var\(--cortex-assistant-block-gap\)\)/)
  })
})
