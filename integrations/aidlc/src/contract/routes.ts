/**
 * Values both sides of the `/api/aidlc/*` seam must agree on, written once (browser-safe constants
 * only: no import from core, React or Node). The host registers its routes and builds the guard
 * that keeps agents off the action routes from these names; the client builds its URLs from them.
 */

/** The same-origin base of every AIDLC route. */
export const API_BASE = '/api/aidlc'

/** GET routes (read only), by the name the client calls them. The value is the path under API_BASE. */
export const READ_ROUTE_NAMES = {
  snapshot: 'snapshot', state: 'state', setup: 'setup', kit: 'kit', task: 'task', doc: 'doc',
  requirement: 'requirement', config: 'config', unit: 'campaign/unit',
} as const
export type ReadRouteName = (typeof READ_ROUTE_NAMES)[keyof typeof READ_ROUTE_NAMES]

/**
 * POST routes (a person's click, never an agent's call). The guard rule that denies agents these
 * routes must be built from this table, so a route added here is denied without a second edit.
 */
export const ACTION_ROUTE_NAMES = {
  approve: 'approve', requestChanges: 'request-changes', resume: 'run/resume', retryKit: 'kit/retry',
  setup: 'setup', config: 'config', stopCampaign: 'campaign/stop',
} as const
export type ActionRouteName = (typeof ACTION_ROUTE_NAMES)[keyof typeof ACTION_ROUTE_NAMES]

/** The full path of a route: `/api/aidlc/<name>`. */
export function apiPath(name: ReadRouteName | ActionRouteName): string {
  return `${API_BASE}/${name}`
}

/** The refusal code of a route asked about a session the host has not opened (HTTP 404). */
export const NO_SESSION_CODE = 'no-session'

/** The Now card key of a body the switched-off plugin no longer governs. */
export const PLUGIN_OFF_KEY = 'plugin-off'

/** Run ids of a campaign start with this; every other run id is a general lifecycle run. */
export const CAMPAIGN_RUN_PREFIX = 'camp-'

/** True when the run id names a campaign run. */
export function isCampaignRunId(id: string | null | undefined): id is string {
  return typeof id === 'string' && id.startsWith(CAMPAIGN_RUN_PREFIX)
}
