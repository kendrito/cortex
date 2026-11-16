/**
 * The events the pane dispatches on its root (A08a). A leaf module with no import, so the harness
 * (`pane/dev`) and the app body can take the names without loading the pane component.
 */

/** Event on the pane root that asks the map to hide its tooltip (Escape, first step of the order). */
export const HIDE_TIP_EVENT = 'aidlc-hide-tip'
/**
 * Event on the pane root that asks the host to leave full screen (Escape, last step of the order; not from a
 * text field). Not bubbling: the app body (A20 `src/client/Body.tsx`, same name) and the harness listen in
 * the capture phase.
 */
export const LEAVE_FULLSCREEN_EVENT = 'aidlc-leave-fullscreen'
