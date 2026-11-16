/** Every sentence the client wiring shows outside the pane (the pane's own copy is `src/pane/model/copy.ts`). */

import { CONFIG_PROFILES } from '../contract/index.js'
import { MODE_NAME, PRESET_NAME } from '../pane/model/copy.js'

export const CLIENT = {
  tabTitle: 'AIDLC',
  guideDescription: 'The plan, tasks, gates and agents of this session, live.',
  badgeTitle: 'Open the AIDLC pane',
  badgeAria: (chip: string) => (chip ? `AIDLC, ${chip}. Open the AIDLC pane` : 'Open the AIDLC pane'),
  devLoading: 'Loading the scripted scenario',
} as const

/** Failures of the pane's own requests and commands, in the words the pane shows. */
export const WIRE = {
  /** A request that never reached Cortex (the browser could not connect). */
  unreachable: 'Cortex could not be reached. Try again.',
  /** The same, as the reason beside the out-of-date mark of a body in hand (no full stop: shown in brackets; the feed retries by itself). */
  unreachableReason: 'Cortex could not be reached',
  /** A plan read the host did not answer within the feed's limit, as the reason beside the out-of-date mark (same form). */
  readTimedOut: 'Cortex did not answer in time',
  /** "Turn on now" failed; `why` is the command's own answer. */
  turnOnFailed: (why: string) => `AIDLC could not be turned on: ${why}`,
  /** "Turn on now" failed with nothing to quote. */
  turnOnFailedBare: 'AIDLC could not be turned on. Try again, or type /aidlc on in the chat.',
  /** An answer that reached the pane but is not what the contract describes (the mismatch itself is logged, never shown). */
  badAnswer: 'Cortex sent an answer the pane could not read. Try again.',
  /** A JSON read whose body was not JSON. */
  notJson: 'The answer was not JSON.',
  /** A document read whose JSON answer had no text. */
  noText: 'The answer carried no text.',
  /** A refusal with no message of its own. */
  httpFailed: (status: number) => `The request failed (HTTP ${String(status)}).`,
  /** A 2xx answer to an action that is not `{ ok, rev }`. */
  notConfirmed: 'The answer did not confirm the action.',
  /** The choice held on the setup card is not a valid set of values. */
  badChoice: (problems: string) => `The chosen settings are not valid: ${problems}`,
  /** A save for a repo with no settings file yet. */
  notSetUp: 'This repo is not set up yet. The settings are saved when you set it up.',
  /** A save from a read that carried no nonce. */
  noNonce: 'These settings cannot be saved from here. Read them again and retry.',
  /** A second save from one read. */
  nonceUsed: 'These settings were already saved once. Read them again before saving.',
  /** The edited values are not a valid set. */
  badValues: (problems: string) => `The settings are not valid: ${problems}`,
  /** The reason beside the out-of-date mark while the connection is lost (shown in brackets). */
  offlineReason: 'the connection to Cortex was lost',
  /** The health line of a body in hand that could not be refreshed; `why` is one of the reasons above. */
  staleBody: (why: string) => `The plan view could not be refreshed (${why}). It shows the last one read.`,
} as const

/**
 * The pane could not be drawn (a render error, defects H1-11): the words of the load-failed state
 * (FINAL-DESIGN 9.5 keeps its title and Retry), with a detail that names what happened.
 */
export const RENDER_FAILED = {
  detail: 'The AIDLC pane could not be drawn from what Cortex sent. Nothing in the run was changed.',
  ask: 'retry, or reload the window if it happens again.',
} as const

/**
 * The Now card while the host has not opened the session (`GET /api/aidlc/snapshot` answers 404
 * `no-session`: after a restart a restored session is opened again on its next message, L4-aw1). Never the
 * load-failed wording: nothing is locked and the kit is not the cause.
 */
export const NO_SESSION = {
  title: 'This session is not open yet',
  detail: 'Cortex has not opened this session since it started, so its plan, gates and agents are not updated here yet. The pane follows again as soon as the session opens.',
  ask: 'send a message in this session, or open it again, to continue.',
  /** The reason beside the out-of-date mark of a body in hand (no full stop: it is shown in brackets). */
  reason: 'Cortex has not opened this session yet',
  /** The reason of a block with nothing to show. */
  unavailable: 'Cortex has not opened this session yet.',
} as const

export const CARD = {
  summary: (on: boolean) => `Plans, task gates and agents for a session, shown live in the AIDLC pane. ${on ? 'On.' : 'Off.'}`,
  enabled: 'Enable AIDLC',
  enabledHint: 'A session that needs a plan runs through the lifecycle of its workspace: plan, tasks, gates and your approvals, shown live in the AIDLC pane.',
  autoStart: 'Start',
  autoStartHint: 'Auto: AIDLC starts by itself when a request needs a plan, or looks like a large refactor or a code translation. Suggest: it mentions it once. Off: only /aidlc on.',
  autoStartOptions: [['auto', 'Auto'], ['suggest', 'Suggest'], ['off', 'Off']] as const,
  autoResume: 'Resume runs after a restart',
  autoResumeHint: 'A run that was working when Cortex stopped goes on by itself, unless an approval of yours is open.',
  campaignDetect: 'Detect translation and refactor campaigns',
  campaignDetectHint: 'A request to port or refactor a large body of code is announced as a campaign, with a one-click Stop.',
  campaignWorkers: 'Campaign workers',
  campaignWorkersHint: 'Units translated at the same time, 1 to 8.',
  maxRounds: 'Round limit',
  maxRoundsHint: 'Most rounds one run may take. At the limit the run pauses and asks before it goes on.',
  newRepos: 'Default for new repos',
  newReposHint: 'Used when a repo is set up. A repo that has aidlc/aidlc.config.toml always uses its own settings: change them with the gear in the AIDLC pane.',
  profile: 'Preset',
  /** Each kit profile under the name of the preset it makes (the settings sheet's names), with the kit's own word. */
  profileOptions: CONFIG_PROFILES.map(p => [p, `${PRESET_NAME[p]} (${p})`] as const),
  mode: 'Mode',
  /** The modes Cortex offers, under the settings sheet's names. */
  modeOptions: (['governance', 'assisted'] as const).map(m => [m, MODE_NAME[m]] as const),
  kitPath: 'Kit folder',
  kitPathHint: 'Optional. Leave it empty to use the kit bundled with Cortex.',
  python: 'Python',
  pythonHint: 'Python 3.11 or newer runs the kit. Nothing is installed for you.',
  kitChecking: 'Checking the kit…',
  kitLine: (k: { ok: boolean; version: string | null; source: string | null; root: string | null; reason: string | null }): string => {
    if (!k.ok) return `Kit not usable: ${k.reason ?? 'no reason given'}`
    const v = k.version ?? 'unknown version'
    if (k.source === 'bundled') return `Bundled kit ${v}`
    if (k.source === 'setting') return `Kit ${v} from the Kit folder setting${k.root ? `: ${k.root}` : ''}`
    if (k.source === 'env') return `Kit ${v} from AIDLC_KIT${k.root ? `: ${k.root}` : ''}`
    return `Kit ${v}${k.root ? ` at ${k.root}` : ''}`
  },
  save: 'Save',
  saving: 'Saving…',
  saved: 'Saved.',
  notSaved: 'Could not save; reload the page and try again.',
  invalidNumber: (label: string, min: number, max: number) => `${label} must be a whole number from ${String(min)} to ${String(max)}.`,
} as const
