// The pane the harness mounts. scripts/build-dev.mjs swaps this module for the real `Pane` of
// src/pane/components/shell/Pane.tsx once that file exists (IS_PLACEHOLDER false); until then, and for
// the type check, the placeholder below stands in.
export { PlaceholderPane as Pane } from './placeholder-pane.js'
export const IS_PLACEHOLDER: boolean = true
