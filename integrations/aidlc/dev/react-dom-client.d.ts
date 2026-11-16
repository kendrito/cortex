// The integration has no @types/react-dom of its own (React is the page's in Cortex); the harness needs
// only this entry point, bundled from the web app's copy by scripts/build-dev.mjs.
declare module 'react-dom/client' {
  import type { ReactNode } from 'react'
  export interface Root { render(children: ReactNode): void; unmount(): void }
  export function createRoot(container: Element | DocumentFragment): Root
}
