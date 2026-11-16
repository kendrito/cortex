/**
 * Window event names of the mini chat. A leaf module (no imports), so the shell (`Pane.tsx`), the dev props
 * and the chat can all import it without a cycle and without pulling the dev folder into the product bundle.
 * This is the one declaration of each name.
 */

/** The harness sends this for "Answer in chat" in full screen: the pane opens the mini chat and focuses its field. */
export const FOCUS_CHAT_EVENT = 'aidlc-dev-focus-chat'
