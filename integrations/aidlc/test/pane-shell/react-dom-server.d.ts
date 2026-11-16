// The integration has no @types/react-dom (React is the page's in Cortex); the shell suites need only
// this entry point, bundled from the web app's copy by test/pane-shell/run.mjs. (`react-dom/client` is
// declared by dev/react-dom-client.d.ts.)
declare module 'react-dom/server' {
  import type { ReactNode } from 'react'
  export function renderToStaticMarkup(element: ReactNode): string
}
