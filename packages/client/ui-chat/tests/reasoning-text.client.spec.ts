import { describe, expect, it } from 'vitest'
import { reasoningText } from '../src/client/reasoning-text.ts'

describe('reasoning display text', () => {
  it.each([
    '',
    'Ordinary reasoning',
    '\n  Original text  \n',
    '<note>Original text</note>',
    'Text <signature>inline</signature> stays',
  ])('preserves ordinary reasoning %j', (text) => {
    expect(reasoningText(text)).toBe(text)
  })

  it.each([
    ['<signature>opaque</signature>\nVisible', 'Visible'],
    ['<signature>opaque</signature>\r\n\r\nVisible\n', 'Visible\n'],
    ['<signature>opaque</signature>', ''],
    ['<signature>opaque', ''],
    ['<sig', ''],
    ['<', ''],
  ])('strips a leading signature block from %j', (text, display) => {
    expect(reasoningText(text)).toBe(display)
  })
})
