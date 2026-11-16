/**
 * Host half of the AIDLC integration (the package's main entry, `lib/host.js`). The plugin lives in
 * `src/host/` (MASTER-PLAN A.2); this file only re-exports its Cordis face: `name`, `inject`,
 * `Config` and `apply`, plus the types wave 8 packages and tests read.
 */
export { apply, Config, inject, name, WAVE8_INJECT, AidlcRuntime, PROJECTION_KEY, API } from './host/index.js'
export type { AidlcHost, Registries } from './host/index.js'
