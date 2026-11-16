/**
 * Framework-free notice for optional client plugins that did not activate.
 * The boot audit lets the application mount without them; this notice keeps
 * a silently missing plugin from being mistaken for a working one. It does not
 * depend on any client plugin, so it renders whichever plugin failed.
 * @module @cortex/client-web/src/boot-notice
 */
import type { InactiveClientEntry } from './boot-client.ts'
import css from './boot-notice.module.css'

/** Names listed before the notice summarizes the rest as a count. */
const LISTED_NAMES = 5

/**
 * Notice body text for a set of inactive entry names.
 * @param names - Names of the inactive entries; must be non-empty.
 * @returns The sentence naming the first entries, the count of the rest, and where the details are.
 */
export function bootNoticeText(names: readonly string[]): string {
  const listed = names.slice(0, LISTED_NAMES).join(', ')
  const rest = names.length - LISTED_NAMES
  const subject = rest > 0 ? `${listed} and ${String(rest)} more` : listed
  return `${subject}. The app is running without ${names.length === 1 ? 'it' : 'them'}; the developer console has the details.`
}

/** Dismissible status notice attached to the document body, outside the renderer's mount point. */
export class BootNotice {
  private readonly root: HTMLDivElement

  /**
   * Build and attach the notice.
   * @param document - Document that owns the application mount point.
   * @param entries - Optional entries the activation audit found inactive; must be non-empty.
   */
  constructor(document: Document, entries: readonly InactiveClientEntry[]) {
    const names = entries.map(entry => entry.name)
    this.root = document.createElement('div')
    this.root.className = css.notice ?? ''
    this.root.dataset.cortexBootNotice = ''
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('aria-live', 'polite')
    const text = document.createElement('div')
    text.className = css.text ?? ''
    const title = document.createElement('div')
    title.className = css.title ?? ''
    title.textContent = names.length === 1 ? 'A plugin did not load' : `${String(names.length)} plugins did not load`
    const body = document.createElement('div')
    body.className = css.body ?? ''
    body.textContent = bootNoticeText(names)
    body.title = entries.map(entry => `${entry.name}: ${entry.reason}`).join('\n')
    text.append(title, body)
    const dismiss = document.createElement('button')
    dismiss.type = 'button'
    dismiss.className = css.dismiss ?? ''
    dismiss.textContent = 'Dismiss'
    dismiss.addEventListener('click', () => { this.dispose() })
    this.root.append(text, dismiss)
    document.body.append(this.root)
  }

  /** Remove the notice; safe to call more than once. */
  dispose(): void {
    this.root.remove()
  }
}
