// @vitest-environment jsdom
import type { Context } from '@cortex/cordis'
import type { PropsRuntime } from '@cortex/client-ui-slots'
import { createClientTest, webApp } from '@cortex/client-test-runtime/src/assembly/index.ts'
import { usePinnedBrowserLanguages } from '@cortex/client-test-runtime'
import { act, fireEvent, screen } from '@testing-library/react'
import { expect, onTestFinished } from 'vitest'

usePinnedBrowserLanguages('en-US')

const it = createClientTest({
  roster: webApp.without(['@cortex/client-ui-settings-models']),
}, { mount: true })

function Section() { return null }

function SectionIcon({ size, active }: PropsRuntime<'settings.section.icon'>) {
  return <svg width={size} height={size} viewBox="0 0 16 16" data-testid="section-icon" data-active={active}>
    <circle cx="8" cy="8" r="6" fill="currentColor" />
  </svg>
}

const contribution = {
  name: 'test-settings-icon',
  inject: ['slots'],
  apply(ctx: Context) {
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id: 'custom', label: 'Custom',
    }, Section))
    ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
      name: 'settings.section.icon', id: 'custom', label: 'Unused icon label',
    }, SectionIcon))
    ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
      name: 'settings.section.icon', id: 'unmatched',
    }, SectionIcon))
  },
}

it('renders a contributed section icon and restores the default after its plugin unloads', async ({ start }) => {
  // jsdom omits the browser method used when the settings row receives focus.
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value() {} })
  onTestFinished(() => {
    if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    else Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
  })
  const c = await start()
  const plugin = c.ctx.plugin(contribution)
  await act(async () => { await plugin })
  // Cortex has no account menu: the sidebar's fallback Settings trigger opens the panel.
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  const row = screen.getByRole('button', { name: 'Custom' })
  const icon = screen.getByTestId('section-icon')
  expect(row.contains(icon)).toBe(true)
  expect(row.querySelector('[data-slot="settings.section.icon"]')?.tagName).toBe('SPAN')
  expect(screen.getAllByTestId('section-icon')).toHaveLength(1)
  expect(icon.getAttribute('width')).toBe('16')
  expect(icon.getAttribute('data-active')).toBe('false')
  expect(row.textContent).toBe('Custom')
  const general = screen.getByRole('button', { name: 'General' })
  expect(general.querySelector('[data-slot="settings.section.icon"]')?.tagName).toBe('SPAN')
  // Cortex glyphs carry no data-icon attribute; the default glyph's markup identifies it.
  const fallback = general.querySelector('svg')?.outerHTML
  expect(fallback).toBeTruthy()
  fireEvent.click(row)
  expect(icon.getAttribute('data-active')).toBe('true')
  expect(row.getAttribute('aria-current')).toBe('true')

  const replacement = c.ctx.plugin({
    name: 'test-settings-icon-replacement', inject: ['slots'],
    apply(ctx) {
      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon', id: 'general',
      }, SectionIcon))
    },
  })
  await act(async () => { await replacement })
  expect(general.querySelector('[data-testid="section-icon"]')).not.toBeNull()
  await act(async () => { await replacement.dispose() })
  expect(general.querySelector('svg')?.outerHTML).toBe(fallback)
  await act(async () => { await plugin.dispose() })
  expect(screen.queryByRole('button', { name: 'Custom' })).toBeNull()
  expect(c.ctx.slots.entries('settings.section.icon')).toHaveLength(0)
}, 60_000)
