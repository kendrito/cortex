/**
 * The error boundary around the pane (defects H1-11). A render error anywhere under it (a body the model
 * cannot derive, a source whose `get()` throws, a newer host) would otherwise reach the host's slot boundary,
 * which draws an empty box until the tab is mounted again, while the chip and the badge go on saying the run
 * is going. Here the tab shows the load-failed state instead (FINAL-DESIGN 9.5: Now card kind `problem`,
 * "The plan could not be read", with Retry), drawn with the pane's own classes and the model's own
 * load-failed card, so it is the card the person already knows. Only the detail and the needs line differ:
 * the 4 s sentence would not be true here.
 *
 * Retry mounts the pane again from nothing and calls `onRetry` (the real body reads the whole snapshot
 * again). The error is written to the console once per failure, never shown raw.
 */

import { Component, Fragment, useLayoutEffect, useRef, type ErrorInfo, type ReactElement, type ReactNode } from 'react'
import { DATA_ACT } from '../pane/components/shell/actions.js'
import { loadingNow, NOW, SHELL } from '../pane/model/index.js'
import { DEFAULT_UI } from '../pane/model/types.js'
import { injectPaneStyles } from '../pane/styles/index.js'
import { aid, cx } from '../pane/styles/cls.js'
import { RENDER_FAILED } from './strings.js'

export interface PaneBoundaryProps {
  /** Called after the boundary was reset by Retry (the real body: `feed.retry()`). */
  onRetry(): void
  /** Where the error goes (the console in the app; tests count the calls). */
  log?(message: string, error: unknown): void
  children: ReactNode
}

interface BoundaryState { failed: boolean; round: number }

const logToConsole = (message: string, error: unknown): void => { console.error(message, error) }

export class PaneBoundary extends Component<PaneBoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false, round: 0 }
  /** One console line per failure: React may report the same failed render more than once. */
  private logged = false

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    if (this.logged) return
    this.logged = true
    const what = error instanceof Error ? error.message : String(error)
    ;(this.props.log ?? logToConsole)(`AIDLC: the pane could not be drawn: ${what}${info.componentStack ?? ''}`, error)
  }

  private readonly retry = (): void => {
    this.logged = false
    this.setState(s => ({ failed: false, round: s.round + 1 }))
    this.props.onRetry()
  }

  override render(): ReactNode {
    if (this.state.failed) return <RenderFailed onRetry={this.retry} />
    // a new key per Retry: the pane starts again from nothing, with no state of the failed render
    return <Fragment key={this.state.round}>{this.props.children}</Fragment>
  }
}

/** The load-failed card on the docked layout, standing in for a pane that could not be drawn. */
function RenderFailed({ onRetry }: { onRetry(): void }): ReactElement {
  const root = useRef<HTMLDivElement>(null)
  const retry = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const d = root.current?.ownerDocument
    if (d) injectPaneStyles(d)
    // the focus was inside the pane that went away: Retry is the one control left
    if (d && (d.activeElement === null || d.activeElement === d.body)) retry.current?.focus({ preventScroll: true })
  }, [])
  // the model's own load-failed card (state word, title, Retry), so the words stay in one place
  const now = loadingNow({ ...DEFAULT_UI, loadFailed: true }, Date.now())
  const action = now.actions[0]
  return (
    <div ref={root} className={cx('root')} data-screen="loading" data-layout="docked" data-aidlc-render-failed="" role="complementary" aria-label={SHELL.paneLabel}>
      <div className={cx('dk')}>
        <div className={cx('dk-scroll')} {...aid('r-scroll')} data-window-drag-exclude="">
          <div className={cx('dk-now')} {...aid('r-nowbox')}>
            <section className={cx('nowc')} {...aid('r-now')} data-ah="" data-kind={now.kind} aria-label={SHELL.nowLabel}>
              <div className={cx('nc-main')}>
                <div className={cx('nc-in')} role="alert">
                  <div className={cx('nc-state')}><i className={cx('dot', now.dot)} /><span>{now.state}</span><span className={cx('clk')}>{now.time}</span></div>
                  <h3 className={cx('nc-title')} title={now.title}>{now.title}</h3>
                  <p className={cx('nc-detail')}>{RENDER_FAILED.detail}</p>
                  <div className={cx('nc-acts')}>
                    <button ref={retry} type="button" className={cx('btn', 'primary')} data-act={DATA_ACT.retryload} onClick={onRetry}>{action?.label ?? NOW.retry}</button>
                  </div>
                </div>
              </div>
              <div className={cx('nc-needs')}><b>{NOW.neededFromYou}</b> {RENDER_FAILED.ask}</div>
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}
