// Keyless browser coverage for the AIDLC pane (MASTER-PLAN E.2 A23, F.1) over the shipped Web composition.
// Two sources, no model call anywhere (the scaffold's route-only adapter fails any stream; every case also counts
// `llm/stream` calls and session `turn/start` events and asserts both stay at zero):
// - the scripted source (MASTER-PLAN C.4: the hidden devScenarios setting from aidlc-pane.overlay.yml plus
//   ?aidlcScenario=): goldens for docked, full screen, approval, translation, kit problem, off, not set up and finished.
//   The page clock is paused BEFORE each navigation and only moved by explicit runFor steps; once the scripted pane
//   is mounted the steps stay under the source's step delay (source.ts boot: the next step 1200 ms / speed after the
//   fast-forward), so every golden is exactly step `at` of the script, run after run;
// - the real source: off, not set up (with the setup preview, nothing written) and a kit problem (a second scaffold
//   whose kitPath points at an empty folder), driven by `/aidlc` commands only. Commands go through the composer's
//   trigger menu (the claim path of goal-command-presentation.e2e) and are proven by their command/run and
//   command/done events, so a command that falls through to the model fails here, not as a later screen timeout;
// - the per-repo settings layer on the real source (MASTER-PLAN A.8b): Light preselected on the setup card, Balanced
//   through "Change" written by setup, then one gate saved from the header gear (confirm step, only that line of
//   aidlc/aidlc.config.toml changed, the pane and the transcript card reflect it, no model call), with goldens of the
//   layer, its confirm step and the pane after the save.
// Every case also checks the network rule of C.2 item 3: the scripted source makes no /api/aidlc request; the real
// source talks to same-origin /api/aidlc routes and the app's own stream only. Every /api/aidlc response status is
// recorded and printed in the failure message of each pane wait, with the host's error `code` for a non-2xx (or "not
// JSON: route not mounted"), so a failure names the route and can be pinned to the host (A10), the client wiring
// (A20) or this test. Before any case, each scaffold must have started the AIDLC host entry (the `aidlcRecords`
// service present and GET /api/aidlc/kit answering 200); otherwise the suite fails at once naming the web bundle row.
// Each case starts docked with the page clock flowing and restores that in `finally`, whatever happened.
// Selectors mirror the pane's markup (integrations/aidlc/src/pane: `.aidlc-root` with data-screen/data-layout,
// `.aidlc-nowc` with data-kind, `.aidlc-nc-title`, buttons with data-act, role complementary named "AIDLC", the toast
// `[data-aidlc-id="toast"]`), the client body (src/client/Body.tsx: `data-aidlc-session`, plus `data-aidlc-dev` on the
// scripted path) and the right sidebar's dock kit; nothing is imported from the integration or a client package
// (README: host-face tests).
// Cortex keeps a hidden right sidebar for every retained background session (RightbarRoot.tsx), so every pane and
// right-sidebar selector is scoped to `[data-sidebar-right-session]:not([hidden])`, as plan-review.e2e and
// sidebar-right.e2e do; header controls are taken visible-only.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page, Request } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { SessionEvent } from '@cortex/session/types'
import type {} from '@cortex/commands/types'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode,
  type WebConsoleTripwire, type WebScaffold,
} from './scaffold.ts'
import { REPO_ROOT, connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/aidlc-pane', import.meta.url))
const OVERLAY = fileURLToPath(new URL('./aidlc-pane.overlay.yml', import.meta.url))
const SEEDED = join(REPO_ROOT, 'integrations/aidlc/test/fixtures/workspaces/recorded/proj')
const MODE = webSnapshotMode()

/**
 * The title of the seeded workspace's task (`# Task <n>: <title>` heading of its one file in aidlc/tasks/), read from
 * the fixture so a re-recorded seed cannot drift. The pane's task row draws the number and the title in separate
 * spans of one element ("2" and "Port the parser module"), never the word "Task", so the tier 1 check matches that.
 */
function seededTaskTitle(): string {
  const dir = join(SEEDED, 'aidlc', 'tasks')
  for (const name of readdirSync(dir).filter(entry => entry.endsWith('.md')).sort()) {
    // trimStart also drops the byte order mark the fixture files start with
    const head = readFileSync(join(dir, name), 'utf8').trimStart().split(/\r?\n/u)[0] ?? ''
    const match = /^#\s*Task\s+\d+\s*:\s*(.+?)\s*$/u.exec(head)
    if (match !== null) return match[1]!
  }
  throw new Error(`no "# Task <n>: <title>" heading in ${dir}`)
}
/** `text` as a literal inside a RegExp source. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^$()|[\]{}\\]/gu, String.raw`\$&`)
}
/** The status the e2e gives the seeded task in its COPY: closed, in the form the kit writes (snapshot/parse.ts). */
const CLOSED_STATUS = 'complete (commit 0000000, 2026-11-12)'

/**
 * Closes every task of a COPY of the seeded workspace (never the fixture): the value line under "## Status:" becomes
 * CLOSED_STATUS. Only that value changes; the byte order mark and every line ending (the fixture mixes CRLF and LF)
 * stay as they are.
 */
function closeSeededTasks(root: string): void {
  const dir = join(root, 'aidlc', 'tasks')
  const names = readdirSync(dir).filter(entry => entry.endsWith('.md'))
  if (names.length === 0) throw new Error(`no task file in ${dir}`)
  for (const name of names) {
    const path = join(dir, name)
    const text = readFileSync(path, 'utf8')
    const closed = text.replace(/^(## Status:[^\S\r\n]*\r?\n)[^\r\n]*/mu, `$1${CLOSED_STATUS}`)
    if (closed === text) throw new Error(`no "## Status:" value line in ${path}`)
    writeFileSync(path, closed, 'utf8')
  }
}

/** The kit folder's path in every form the pane may show it (as written, with forward slashes, YAML-escaped). */
function kitPathTokens(kit: string): [string, string][] {
  const forms = [kit.replaceAll('\\', '\\\\'), kit, kit.replaceAll('\\', '/')]
  return [...new Set(forms)].map((form): [string, string] => [form, '{{kit}}'])
}

/** The header count of the task list (pane/model/copy.ts `tasksComplete`): "<done> of <total> tasks complete". */
const TASKS_COMPLETE = /\b\d+ of \d+ tasks complete\b/u

// Mirrored from integrations/aidlc/src/pane (components/shell/Pane.tsx root, NowCard.tsx, Toast.tsx, actions.ts
// DATA_ACT, model/copy.ts), src/client/Body.tsx and src/host/runtime.ts (the kit card); a drift fails loudly.
const RIGHT = '[data-sidebar-right-session]:not([hidden])'
const PANE = `${RIGHT} .aidlc-root`
const BODY = `${RIGHT} [data-aidlc-session]`
const DEV_BODY = `${RIGHT} [data-aidlc-session][data-aidlc-dev]`
const REAL_BODY = `${RIGHT} [data-aidlc-session]:not([data-aidlc-dev])`
const DEV_PANE = `${DEV_BODY} .aidlc-root`
const LANDMARK = `${RIGHT} [role="complementary"][aria-label="AIDLC"]`
const NOW = '.aidlc-nowc'
const NOW_TITLE = '.aidlc-nc-title'
const NOW_ACTS = '.aidlc-nc-acts button[data-act]'
const TOAST = '[data-aidlc-id="toast"]'
const COMPOSER = '[data-composer-input][contenteditable="true"]'
const COPY = {
  turnOn: 'Turn on now',
  setUp: 'Set up AIDLC',
  preview: 'Preview the files',
  approve: 'Approve design',
  retryKit: 'Retry the kit',
  showKit: 'Show kit path',
  approvedToast: 'Design approved',
  /** host/runtime.ts composeProblem: the kit location failed. */
  kitTitle: 'The AIDLC kit was not found',
  /** pane/model/copy.ts NOW.loadFailedTitle: the pane's own card when no snapshot arrived (key `loadfail`). */
  loadFailTitle: 'The plan could not be read',
  /** src/client/Body.tsx: the scripted pane module failed to load. */
  devLoadFailed: 'AIDLC: the scripted scenario could not be loaded',
  /** ui-chat locale message.turnError: a failed model turn in the transcript. */
  turnFailed: 'This turn failed',
  /** host/index.ts: the /aidlc command's description, part of its trigger menu option's name. */
  commandDescription: /AIDLC for this session/u,
} as const
/** DATA_ACT of the kit card's buttons (retry-kit, show-kit) and of the loadfail card's retry (retryload). */
const ACT = { retryKit: 'retry', showKit: 'kitinfo', retryLoad: 'retryload' } as const
/** The setup preview toast (components/shell/strings.ts TOAST.preview): files per top folder, or a plain count. */
const PREVIEW_TOAST = /^[^\s,]+\/ \d[\d,]* files?(?:, [^\s,]+\/ \d[\d,]* files?)*$|^\d[\d,]* files?$/u
/**
 * The per-repo settings layer (MASTER-PLAN A.8b; A08a components/shell/RepoSettings.tsx), by the copy and aria A.8b
 * specifies: the header gear, the setup card's "Change" link, the layer (the pane's Layer: role dialog), preset cards
 * as radios, each gate a radiogroup named after it with Blocks / Warns / Off, footer Cancel / Save, the confirm step
 * when a gate goes Off, and the transcript card of a save. The same hooks as the rig (aidlc-rig/lib/app.mjs SETTINGS).
 */
const SETTINGS = {
  gear: 'AIDLC settings for this repo',
  change: /^Change\b/u,
  layer: /settings/iu,
  presets: ['Light', 'Balanced', 'Strict', 'Custom'],
  /** The layer's body while it reads the repo's settings (components/shell/settings.ts SETTINGS.loading): no radios yet. */
  loading: 'Reading the settings',
  save: 'Save',
  footer: 'Saved in aidlc/aidlc.config.toml in this repo. Every chat in this repo uses it.',
  confirmQuestion: 'Turn off Validation checks?',
  confirm: /^(Turn (it |them )?off|Save anyway|Confirm)\b/u,
  /** The transcript card's one-line summary (host/loop/actions.ts saveConfig: the `summary` of the notice source). */
  cardSummary: 'AIDLC settings changed',
  /**
   * The card's whole text for the one change this case saves (host/loop/cards.ts TRANSCRIPT.config over
   * host/config.ts changeLabel: the gate label "Validation", "checks", the gate word "Off"), so it lists only that.
   */
  cardText: 'AIDLC settings changed: Validation checks: Off',
} as const
/**
 * A transcript notice outside a turn (packages/client/ui-chat ContextInjectionRow over ui-primitives DisclosureRow):
 * a collapsed row whose visible text is the producer label and `[data-context-summary]`; the row
 * (`[data-disclosure-row]`, a button with aria-expanded) opens on a click, and only then is
 * `[data-context-injection-body]` with the full text drawn.
 */
const TRANSCRIPT_NOTICE = {
  summary: '[data-context-summary]',
  row: 'xpath=ancestor::*[@data-disclosure-row][1]',
  body: '[data-context-injection-body]',
} as const
/** The open settings layer inside the foreground pane (a closed Layer is `hidden`). */
const SETTINGS_LAYER = `${PANE} [role="dialog"]:not([hidden])`
/** POST /api/aidlc/config answered 200 (PageLog line). */
const CONFIG_SAVED = '200 POST /api/aidlc/config'

/**
 * Page time the snapshot may use after the scripted pane mounted: below the source's 1200 ms step delay at speed 1,
 * minus the 100 ms the mount can precede its detection (one pre-mount tick) and a 100 ms margin.
 */
const STEP_BUDGET_MS = 1000

/**
 * The pane must be the AIDLC landmark in the app on both sources (FINAL-DESIGN 13; A20's answer to A08a: the tab body
 * is not a landmark, so the pane keeps role complementary). Pane.tsx drops the role whenever `dev` is passed, which
 * A20's DevBody does in the app: requests/A23.md asks A08a/A20 to keep it there, so these goldens show the real
 * pane's accessibility tree.
 */
const SCRIPTED_LANDMARK = 1

/**
 * The scripted cases: golden name, scenario and its mockup parameters, expected screen and Now card kind, and the
 * dock tab chip suffix the case must show whole (a CHIP_SUFFIX key; null: the chip is not judged in this case).
 */
const SCRIPTED = [
  { golden: 'scripted-docked', scn: 'general', params: { at: '27' }, full: false, screen: 'pane', now: null, chip: 'count' },
  { golden: 'scripted-full', scn: 'general', params: { at: '27', mode: 'full' }, full: true, screen: 'pane', now: null, chip: null },
  { golden: 'scripted-approval', scn: 'general', params: { at: '10' }, full: false, screen: 'pane', now: 'approval', chip: 'needsYou' },
  { golden: 'scripted-translation', scn: 'translation', params: { at: '20' }, full: false, screen: 'pane', now: null, chip: 'count' },
  { golden: 'scripted-kit-problem', scn: 'kit', params: {}, full: false, screen: 'pane', now: 'problem', chip: 'kit' },
  { golden: 'scripted-off', scn: 'off', params: {}, full: false, screen: 'off', now: null, chip: null },
  { golden: 'scripted-not-set-up', scn: 'notinit', params: {}, full: false, screen: 'notSetUp', now: null, chip: null },
  { golden: 'scripted-finished', scn: 'finished', params: {}, full: false, screen: 'pane', now: 'done', chip: null },
] as const
const REAL = ['real-off', 'real-not-set-up', 'real-settings', 'real-settings-confirm', 'real-settings-saved', 'real-kit-problem'] as const
const GOLDENS = [...SCRIPTED.map(c => `${c.golden}.expected.md`), ...REAL.map(n => `${n}.expected.md`)]

/**
 * Every describe() and it() title, used by those calls AND by the golden inventory, so the case an inventory
 * message names is always a title the run report shows. A nested case is named as Vitest reports it ("describe > it").
 */
const TITLE = {
  main: 'web e2e: AIDLC pane',
  scripted: (golden: string): string => `scripted source: ${golden.replace(/^scripted-/u, '')}`,
  realOff: 'real source: off, then /aidlc on shows the setup card and writes nothing',
  settings: 'real source: per-repo settings (Light preselected, Balanced through Change, one gate saved)',
  kitDescribe: 'web e2e: AIDLC pane, kit problem on the real source',
  kit: 'shows the kit problem card with tier 1 data and stays usable',
  goldensDescribe: 'web e2e: AIDLC pane goldens',
  inventory: 'keeps the golden inventory closed',
} as const

/** The case that writes each real golden and the last step before its snapshot (a hint, kept apart from the title). */
const REAL_CASE = new Map<string, { title: string; after: string }>([
  ['real-off', { title: `${TITLE.main} > ${TITLE.realOff}`, after: 'the pane reads off' }],
  ['real-not-set-up', { title: `${TITLE.main} > ${TITLE.realOff}`, after: 'the setup preview toast' }],
  ['real-settings', { title: `${TITLE.main} > ${TITLE.settings}`, after: 'the layer from the header gear read the settings' }],
  ['real-settings-confirm', { title: `${TITLE.main} > ${TITLE.settings}`, after: 'the confirm step' }],
  ['real-settings-saved', { title: `${TITLE.main} > ${TITLE.settings}`, after: 'the transcript card' }],
  ['real-kit-problem', { title: `${TITLE.kitDescribe} > ${TITLE.kit}`, after: 'the blank-times check' }],
])

/** `name (written by: "describe > it", after: step)` for an inventory message. */
const goldenWriter = (file: string): string => {
  const name = file.replace(/\.expected\.md$/u, '')
  const real = REAL_CASE.get(name)
  const title = real?.title ?? `${TITLE.main} > ${TITLE.scripted(name)}`
  return `${name} (written by: "${title}"${real ? `, after: ${real.after}` : ''})`
}

/** Waits for `cond`; the scripted cases pass a waiter that moves the paused page clock, the real ones a plain poll. */
type Waiter = (cond: () => Promise<boolean>, what: string, timeoutMs?: number) => Promise<void>

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** A plain poll in real time (the page clock flows). */
const realWait: Waiter = async (cond, what, timeoutMs = 15_000) => {
  const t0 = Date.now()
  while (!(await cond().catch(() => false))) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`${what}: not within ${timeoutMs} ms`)
    await pause(100)
  }
}

/**
 * Moves a PAUSED page clock in explicit steps until `cond` holds. Before the scripted pane mounts the app may use
 * any amount of page time (100 ms steps); from its mount on (the scripted source boots as it mounts) the total stays
 * under STEP_BUDGET_MS, so the next scripted step never fires and the golden is exactly step `at`.
 */
class PausedClock {
  private readonly page: Page
  private sinceMount: number | null = null
  constructor(page: Page) { this.page = page }
  /** Page time used since the scripted pane mounted (null before). */
  get used(): number | null { return this.sinceMount }
  readonly wait: Waiter = async (cond, what, timeoutMs = 30_000) => {
    const t0 = Date.now()
    for (;;) {
      if (this.sinceMount === null && await this.page.locator(DEV_PANE).count() > 0) this.sinceMount = 0
      if (await cond().catch(() => false)) return
      if (Date.now() - t0 > timeoutMs) throw new Error(`${what}: not within ${timeoutMs} ms (page clock paused)`)
      const tick = this.sinceMount === null ? 100 : 16
      if (this.sinceMount !== null && this.sinceMount + tick > STEP_BUDGET_MS) {
        throw new Error(`${what}: would move the page clock ${this.sinceMount + tick} ms past the scripted mount (budget ${STEP_BUDGET_MS} ms, step delay 1200 ms)`)
      }
      await this.page.clock.runFor(tick)
      if (this.sinceMount !== null) this.sinceMount += tick
      await pause(20)
    }
  }
}

/**
 * What one page saw that a failure message must carry: every /api/aidlc response (status, method, path; no query,
 * headers or bodies), failed /api/aidlc requests, and the AIDLC client's console lines.
 */
class PageLog {
  /** One entry per /api/aidlc response: `line` = status, method, path; `code` = the host's error code of a non-2xx. */
  readonly aidlc: { line: string; code: string | null }[] = []
  readonly console: string[] = []
  constructor(page: Page) {
    page.on('response', (response) => {
      const url = new URL(response.url())
      if (!url.pathname.startsWith('/api/aidlc')) return
      const entry: { line: string; code: string | null } = { line: `${String(response.status())} ${response.request().method()} ${url.pathname}`, code: null }
      this.aidlc.push(entry)
      // A non-2xx: the host's own refusal (JSON with a `code`, e.g. routes-read.ts `no-session`) and a route that is
      // not mounted (the app's fallback, not the host's JSON) have different owners. Only `code` is kept.
      if (response.status() < 200 || response.status() > 299) {
        entry.code = 'body pending'
        void response.text().then(
          (text) => { entry.code = errorCode(text) },
          () => { entry.code = 'body unreadable' },
        )
      }
    })
    page.on('requestfailed', (request) => {
      const url = new URL(request.url())
      if (url.pathname.startsWith('/api/aidlc')) this.aidlc.push({ line: `failed (${request.failure()?.errorText ?? 'no response'}) ${request.method()} ${url.pathname}`, code: null })
    })
    page.on('console', (message) => {
      const text = message.text()
      if (text.startsWith('AIDLC')) this.console.push(`${message.type()}: ${text}`)
    })
  }

  /** A cursor for {@link traffic} and {@link consoleSince}. */
  mark(): { aidlc: number; console: number } { return { aidlc: this.aidlc.length, console: this.console.length } }

  /** The /api/aidlc responses since `from`, counted per status and route; "never called" when there were none. */
  traffic(from = 0): string {
    const seen = this.aidlc.slice(from)
    if (seen.length === 0) return '/api/aidlc: never called'
    const counts = new Map<string, number>()
    for (const { line, code } of seen) {
      const key = code === null ? line : `${line} (${code})`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return `/api/aidlc: ${[...counts].map(([line, n]) => (n === 1 ? line : `${line} x${String(n)}`)).join('; ')}`
  }

  consoleSince(from = 0): string[] { return this.console.slice(from) }
}

/**
 * The `code` of a host error body (`{ ok: false, code, message }`), and nothing else of it (no message, no other body
 * text): a short identifier, or 'no code' for JSON without one, or 'not JSON: route not mounted' when the body is not
 * the host's JSON (the request never reached an AIDLC route).
 */
function errorCode(text: string): string {
  let body: unknown
  try { body = JSON.parse(text) } catch { return 'not JSON: route not mounted' }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'not JSON: route not mounted'
  const code = (body as { code?: unknown }).code
  return typeof code === 'string' && /^[\w.-]{1,40}$/u.test(code) ? code : 'no code'
}

/**
 * Fails fast, with the real cause, when the AIDLC host entry did not start in this scaffold. The aidlc plugin injects
 * the `aidlcRecords` service (host/index.ts `inject`); without the records package's load row in the web bundle it
 * stays pending, so there is no `/aidlc` command, every `/api/aidlc` route 404s and the client never sees
 * devScenarios. Every later failure would then blame the wrong owner (A10's command, A20's scripted source).
 */
async function assertAidlcHostActive(scaffold: WebScaffold): Promise<void> {
  const service = (scaffold.ctx as unknown as { get(name: string): unknown }).get('aidlcRecords')
  if (service === undefined || service === null) {
    throw new Error('AIDLC host entry did not activate: the service `aidlcRecords` is missing, so `aidlc (@cortex/aidlc)` '
      + 'stays pending (waiting for service: aidlcRecords): no /aidlc command, no /api/aidlc route, no devScenarios. '
      + 'Owner: the integrator. packages/bundle/web-app/cordis.patch.yml needs the `@cortex/experimental-aidlc` row '
      + '(folder packages/experimental/aidlc-records) loaded before the aidlc row, and packages/bundle/web-app/package.json '
      + 'needs it as a dependency (requests/A10.md item 3, requests/A23.md item 7). Not an A10 or A20 code defect.')
  }
  const response = await scaffold.hostFetch('/api/aidlc/kit')
  const text = await response.text()
  if (response.status !== 200) {
    throw new Error(`AIDLC host routes are not mounted: GET /api/aidlc/kit answered ${String(response.status)} (${errorCode(text)}) `
      + 'although the service `aidlcRecords` is present. Owner: A10 (host/runtime.ts mountRoute of the read routes) or the '
      + "web bundle's `@cortex/aidlc` row in packages/bundle/web-app/cordis.patch.yml.")
  }
}

/** Elapsed-time words drift by a second between runs; everything else stays exact. */
function normalizePane(snapshot: string): string {
  return snapshot.replace(/\b\d+(?:\.\d+)?\s?(?:s|sec|seconds?)\b/gu, '{{n}}s')
}

/**
 * Time slots drawn with no time in a captured pane (clocks are `{{clock}}` there): "as of" with no clock after it
 * (header meta, "Gate results as of", the map legend) and a time line that starts with its comma ("Last gate check
 * , before the kit stopped", ", kit not responding", ", out of date", and since the kit-down words follow the
 * reason, requests/A03.md item 26: ", kit not found", ", Python not found", ", Python too old"). Each hit is
 * returned with a little context.
 */
function blankTimes(snapshot: string): string[] {
  const patterns = [
    /\bas of(?!\s*\{\{clock\}\})/gu,
    /(?:^|[\s:"])\s*,\s*(?:before the kit stopped|kit not responding|out of date|kit not found|Python not found|Python too old)\b/gmu,
  ]
  return patterns.flatMap(pattern => [...snapshot.matchAll(pattern)].map((match) => {
    const at = match.index
    return JSON.stringify(snapshot.slice(Math.max(0, at - 30), at + match[0].length + 10))
  }))
}

/** The settings layer shows a date (the audit start date) that changes from day to day; nothing else is replaced. */
function normalizeSettings(snapshot: string): string {
  return normalizePane(snapshot).replace(/\b\d{4}-\d{2}-\d{2}\b/gu, '{{date}}')
}

/** The leading event count of the activity line in a captured pane ("- text: 20 events No requirements yet ..."). */
const ACTIVITY_COUNT = /^(\s*- '?text: )(\d+) events?\b/gmu

/**
 * Real-source captures only; the scripted goldens keep their exact counts (their scripts are deterministic).
 * Why: the count is session.seq (host/runtime.ts) and the pane re-reads it on its activity throttle (Pane.tsx), so
 * the number drawn depends on when the pane last read the session. The count is checked first (a whole number of at
 * least 1, and one activity line when `activity` is set), then written as `{{n}} events`; agent and token counts
 * stay exact.
 */
function normalizeRealEvents(snapshot: string, activity: boolean): string {
  const counts = [...snapshot.matchAll(ACTIVITY_COUNT)].map(match => match[2])
  if (activity) {
    expect(counts, 'the pane shows one activity line with an event count').toHaveLength(1)
  } else {
    expect(counts.length, 'at most one activity line in the pane').toBeLessThanOrEqual(1)
  }
  for (const count of counts) {
    expect(count, 'the activity event count is a whole number of at least 1').toMatch(/^[1-9]\d*$/u)
  }
  return snapshot.replace(ACTIVITY_COUNT, '$1{{n}} events')
}

/** A real-source pane capture: normalizePane, then the activity event count (`activity`: the line must be there). */
function normalizeRealPane(snapshot: string, activity = false): string {
  return normalizeRealEvents(normalizePane(snapshot), activity)
}

/** A real-source capture of the settings layer, or of the pane after a save: normalizeSettings, then the event count. */
function normalizeRealSettings(snapshot: string, activity = false): string {
  return normalizeRealEvents(normalizeSettings(snapshot), activity)
}

/** The checked preset card of the settings layer ('Light', 'Balanced', 'Strict', 'Custom'), or null. */
async function checkedPreset(layer: Locator): Promise<string | null> {
  for (const name of SETTINGS.presets) {
    const card = layer.getByRole('radio', { name: new RegExp(`^${name}\\b`, 'u') }).first()
    if (await card.count() > 0 && await card.isChecked()) return name
  }
  return null
}

/**
 * The layer has read the settings: the loading body is gone and the preset cards (radios) are drawn. The layer opens
 * at once with "Reading the settings" and fills about 1 to 3 s later, so every read of its radios waits for this.
 */
async function settingsLoaded(layer: Locator): Promise<boolean> {
  if (await layer.getByText(SETTINGS.loading, { exact: true }).count() > 0) return false
  for (const name of SETTINGS.presets) {
    if (await layer.getByRole('radio', { name: new RegExp(`^${name}\\b`, 'u') }).count() > 0) return true
  }
  return false
}

/** A string value of the kit config: `key = "value"` under `[table]` ('' for the top level), or null. */
function kitValue(text: string, table: string, key: string): string | null {
  let current = ''
  for (const line of text.split(/\r?\n/u)) {
    const head = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/u.exec(line)
    if (head !== null) { current = head[1]!; continue }
    const pair = /^\s*([\w.-]+)\s*=\s*"([^"]*)"/u.exec(line)
    if (pair !== null && current === table && pair[1] === key) return pair[2]!
  }
  return null
}

/**
 * The lines of `after` that differ from `before`, each with the table it is in; null when a line was added or removed
 * or the line endings changed (a comment-preserving write of one key changes exactly that key's line).
 */
function changedLines(before: string, after: string): { table: string; line: string }[] | null {
  if (/\r\n/u.test(before) !== /\r\n/u.test(after)) return null
  const a = before.split(/\r?\n/u)
  const b = after.split(/\r?\n/u)
  if (a.length !== b.length) return null
  const out: { table: string; line: string }[] = []
  let table = ''
  b.forEach((line, i) => {
    const head = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?/u.exec(line)
    if (head !== null) table = head[1]!
    if (a[i] !== line) out.push({ table, line })
  })
  return out
}

/** The first visible match (header controls exist once per retained conversation). */
const shown = (page: Page, selector: string): Locator => page.locator(selector).filter({ visible: true }).first()

interface PaneState { screen: string | null; layout: string | null; now: string | null; title: string | null; acts: string[] }

async function paneState(page: Page): Promise<PaneState> {
  return await page.evaluate(([paneSel, nowSel, titleSel, actsSel]) => {
    const root = document.querySelector<HTMLElement>(paneSel!)
    const now = root?.querySelector<HTMLElement>(nowSel!)
    return {
      screen: root?.dataset.screen ?? null,
      layout: root?.dataset.layout ?? null,
      now: now?.dataset.kind ?? null,
      title: now?.querySelector(titleSel!)?.textContent?.trim() ?? null,
      acts: [...(now?.querySelectorAll<HTMLElement>(actsSel!) ?? [])].map(b => b.dataset.act ?? ''),
    }
  }, [PANE, NOW, NOW_TITLE, NOW_ACTS])
}

/** One line for a failure message: the pane's state and the /api/aidlc statuses since `from`. */
async function report(page: Page, log: PageLog, from: { aidlc: number; console: number }): Promise<string> {
  const s = await paneState(page).catch(() => null)
  const pane = s === null
    ? 'pane: unreadable'
    : `pane: screen=${String(s.screen)} now=${String(s.now)} title=${JSON.stringify(s.title)} acts=[${s.acts.join(',')}]`
  const lines = log.consoleSince(from.console)
  return `${pane}; ${log.traffic(from.aidlc)}${lines.length === 0 ? '' : `; console: ${lines.join(' | ')}`}`
}

/** `wait` with the pane state and /api/aidlc statuses added to the failure message. */
async function until(page: Page, log: PageLog, from: { aidlc: number; console: number }, wait: Waiter,
  cond: () => Promise<boolean>, what: string, timeoutMs?: number): Promise<void> {
  try {
    await wait(cond, what, timeoutMs)
  } catch (error) {
    throw new Error(`${messageOf(error)}\n  ${await report(page, log, from)}`)
  }
}

/**
 * Opens the AIDLC tab of the foreground session (the header badge, its right sidebar's AIDLC tab, or the guide entry)
 * and waits for the tab body (`data-aidlc-session`), whichever source then fills it.
 */
async function openPane(page: Page, wait: Waiter): Promise<void> {
  const body = page.locator(BODY).first()
  if (await body.isVisible().catch(() => false)) return
  const badge = shown(page, '[data-testid="aidlc-badge"]')
  if (await badge.count() > 0) {
    await badge.click()
    const opened = await wait(() => body.isVisible(), 'AIDLC tab after the badge', 4_000).then(() => true, () => false)
    if (opened) return
  }
  const expand = shown(page, '[data-sidebar-right-expand]')
  if (await expand.count() > 0) await expand.click()
  const tab = page.locator(`${RIGHT} [data-dockkit-tab-title]`, { hasText: /^AIDLC/u }).first()
  if (await tab.count() > 0) await tab.click()
  else {
    const guide = page.locator(`${RIGHT} [data-sidebar-right-guide-entry="aidlc"]`).first()
    await wait(async () => await guide.count() > 0, 'AIDLC guide entry', 10_000)
    await guide.click()
  }
  await wait(() => body.isVisible(), 'AIDLC tab body', 15_000)
}

/** Puts the foreground right sidebar in full screen or docked; docked with no sidebar shown is already docked. */
async function setFullscreen(page: Page, on: boolean, wait: Waiter): Promise<void> {
  const panel = page.locator(`${RIGHT} [data-sidebar-right-panel]`).first()
  if (await panel.count() === 0) {
    if (on) throw new Error('full screen: no right sidebar panel is shown')
    return
  }
  const want = on ? 'fullscreen' : 'push'
  if (await panel.getAttribute('data-sidebar-right-panel') === want) return
  await page.locator(`${RIGHT} [data-sidebar-right-mode="${want}"]`).first().click()
  await wait(async () => await panel.getAttribute('data-sidebar-right-panel') === want, `panel ${want}`, 5_000)
}

/** The known start of every case: page clock flowing, right sidebar docked. Never throws (it also runs in finally). */
async function settle(page: Page): Promise<void> {
  await page.clock.resume().catch(() => undefined)
  await setFullscreen(page, false, realWait).catch(() => undefined)
}

/**
 * Waits for the scripted pane after the tab opened. Stops early when the tab body is the real one or the scripted
 * module failed to load, and then fails with which precondition broke: (a) the real pane mounted, (b) the client
 * logged that the scripted scenario could not be loaded, (c) the location.search the page saw.
 */
async function waitScriptedPane(page: Page, log: PageLog, from: { aidlc: number; console: number }, wait: Waiter): Promise<void> {
  const loadFailed = (): boolean => log.consoleSince(from.console).some(line => line.includes(COPY.devLoadFailed))
  const mounted = async (): Promise<boolean> => await page.locator(DEV_PANE).count() > 0
  await wait(async () => await mounted() || await page.locator(REAL_BODY).count() > 0 || loadFailed(), 'scripted pane', 10_000)
    .catch(() => undefined)
  if (await mounted()) return
  const real = await page.locator(REAL_BODY).count() > 0
  const devBody = await page.locator(DEV_BODY).count() > 0
  const search = await page.evaluate(() => location.search).catch(() => '(unreadable)')
  const why = real
    ? '(a) the tab body mounted the REAL pane (no data-aidlc-dev): the scripted source was not chosen (devScenarios setting or ?aidlcScenario= not seen by the client)'
    : loadFailed()
      ? `(b) the client logged "${COPY.devLoadFailed}"`
      : devBody
        ? 'the scripted tab body mounted but drew no .aidlc-root'
        : 'no AIDLC tab body is mounted'
  throw new Error(`the scripted pane did not mount: ${why}; (c) location.search=${JSON.stringify(search)}\n  ${await report(page, log, from)}`)
}

/** The Now card on screen must not be the pane's own "The plan could not be read" card (key loadfail). */
async function expectNotLoadFail(page: Page, log: PageLog, from: { aidlc: number; console: number }): Promise<void> {
  const s = await paneState(page)
  const loadFail = s.title === COPY.loadFailTitle || s.acts.includes(ACT.retryLoad)
  if (loadFail) throw new Error(`the Now card is the pane's loadfail card ("${COPY.loadFailTitle}"): no snapshot reached the pane\n  ${await report(page, log, from)}`)
}

/** The app URL with the scripted-source parameters (the token is dropped: the cookie carries the login). */
function scenarioUrl(current: string, scn: string | null, params: Record<string, string> = {}): string {
  const url = new URL(current)
  for (const key of [...url.searchParams.keys()]) url.searchParams.delete(key)
  if (scn !== null) url.searchParams.set('aidlcScenario', scn)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url.toString()
}

/** Requests the pane may not cause: in scripted mode any /api/aidlc request or other host; in real mode any other host. */
function networkViolations(requests: readonly Request[], pageUrl: string, mode: 'scripted' | 'real'): string[] {
  const page = new URL(pageUrl)
  return requests.map(r => r.url()).filter((raw) => {
    const url = new URL(raw)
    if (url.protocol === 'data:' || url.protocol === 'blob:') return false
    if (url.hostname !== page.hostname || url.port !== page.port) return true
    return mode === 'scripted' && url.pathname.startsWith('/api/aidlc')
  })
}

/** The fields of the session events this file reads (command/run, command/done, user/message). */
interface EventData {
  commandId?: string
  name?: string
  args?: string
  kind?: string
  text?: string
  source?: { kind?: string; form?: string; summary?: string }
  content?: readonly { type?: string; text?: string }[]
  /** agent/inbox/spliced: the messages put in the agent's pending inbox (not yet in the session log as messages). */
  inserted?: readonly EventData[]
}
const dataOf = (event: SessionEvent): EventData => (event as { data?: EventData }).data ?? {}
/** The text blocks of a user/message, joined the way the transcript shows them (adjacent text, no separator). */
const messageText = (event: SessionEvent): string =>
  (dataOf(event).content ?? []).map(block => (block.type === 'text' ? block.text ?? '' : '')).join('')
/** An AIDLC transcript notice (host/index.ts notice: a non-user `aidlc` source, form notice) with this summary. */
const isAidlcNotice = (event: SessionEvent, summary: string): boolean => {
  const source = dataOf(event).source
  return event.type === 'user/message' && source?.kind === 'aidlc' && source.form === 'notice' && source.summary === summary
}
/**
 * The same AIDLC notice only queued in the agent's pending inbox: an `agent/inbox/spliced` event that inserted it.
 * runtime.ts card() calls agent.inject (send with target next-step, wakeup false); on an idle agent that only splices
 * the inbox, and the transcript draws pending inbox items of source kind user only, so the card is never written
 * until a later turn claims it.
 */
const isQueuedAidlcNotice = (event: SessionEvent, summary: string): boolean =>
  event.type === 'agent/inbox/spliced' && (dataOf(event).inserted ?? []).some(message =>
    message.source?.kind === 'aidlc' && message.source.summary === summary)

/**
 * The model-call watch of one scaffold: every `llm/stream` call and every session event. A keyless case must end with
 * no model call, no turn and no failed-turn row in the transcript.
 */
class ModelWatch {
  modelCalls = 0
  readonly events: SessionEvent[] = []
  constructor(scaffold: WebScaffold) {
    const count = (): void => { this.modelCalls += 1 }
    scaffold.ctx.on('session/event', (_session, event: SessionEvent) => { this.events.push(event) })
    scaffold.ctx.on('llm/stream', async function* (_request, next) {
      count()
      yield* next()
    })
  }

  async expectNone(page: Page): Promise<void> {
    const turns = this.events.filter(event => event.type === 'turn/start').length
    const failedRows = await page.getByRole('status').filter({ hasText: COPY.turnFailed }).count()
    expect({ modelCalls: this.modelCalls, turns, failedRows }, 'no model call, no turn, no failed-turn row').toEqual({ modelCalls: 0, turns: 0, failedRows: 0 })
  }
}

/**
 * Runs `/aidlc <verb>` the way a person picks it: type `/aidlc`, the trigger menu offers the command, Tab claims it,
 * the verb is typed as its input, Enter. Proven by the command/run (name aidlc, the verb) and command/done (success)
 * events; a line sent to the model instead fails here with the reason.
 */
async function runAidlc(page: Page, watch: ModelWatch, verb: string): Promise<string> {
  const input = shown(page, COMPOSER)
  await input.waitFor({ timeout: 30_000 })
  const from = watch.events.length
  await input.fill('/aidlc')
  const menu = page.getByRole('listbox', { name: 'Trigger suggestions' })
  const option = menu.getByRole('option', { name: COPY.commandDescription }).first()
  await option.waitFor({ timeout: 10_000 }).catch(() => {
    throw new Error('/aidlc is not offered in the composer trigger menu: the host command is not registered (A10, host/index.ts) or the menu did not open')
  })
  await input.press('Tab')
  await realWait(async () => (await input.textContent())?.replace(/\u00a0/gu, ' ') === '/aidlc ', 'the /aidlc claim after Tab', 5_000)
    .catch(async (error: unknown) => { throw new Error(`${messageOf(error)}: the composer reads ${JSON.stringify(await input.textContent())}`) })
  await page.keyboard.type(verb)
  await page.keyboard.press('Enter')
  const since = (): SessionEvent[] => watch.events.slice(from)
  const isRun = (event: SessionEvent): boolean => event.type === 'command/run' && dataOf(event).name === 'aidlc'
  const run = await eventually(() => since().find(isRun), `/aidlc ${verb}: command/run`, 10_000).catch(() => {
    const sent = since().some(event => event.type === 'user/message' && dataOf(event).source?.kind === 'user')
    throw new Error(`/aidlc ${verb} did not run as a command${sent ? ': the composer sent it to the model as a message' : ''} (events: ${since().map(event => event.type).join(', ') || 'none'})`)
  })
  const { commandId, args } = dataOf(run)
  expect(args?.trim(), `/aidlc ${verb}: the command's input`).toBe(verb)
  const done = dataOf(await eventually(
    () => since().find(event => event.type === 'command/done' && dataOf(event).commandId === commandId),
    `/aidlc ${verb}: command/done`, 15_000,
  ))
  expect({ kind: done.kind, text: done.text }, `/aidlc ${verb} succeeded`).toMatchObject({ kind: 'success' })
  await realWait(async () => (await input.textContent())?.trim() === '', `/aidlc ${verb}: the composer clears`, 10_000)
  return done.text ?? ''
}

/** Polls `find` in real time until it returns a value. */
async function eventually<T>(find: () => T | undefined, what: string, timeoutMs: number): Promise<T> {
  const t0 = Date.now()
  for (;;) {
    const found = find()
    if (found !== undefined) return found
    if (Date.now() - t0 > timeoutMs) throw new Error(`${what}: not within ${timeoutMs} ms`)
    await pause(100)
  }
}

/**
 * The dock tab chip (requests/A20.md item 28): "AIDLC" plus a live suffix that must never be cut or covered by the
 * dock kit close fade (the last 30 px of the title while the close shows).
 */
const CHIP_ROOM_PX = 30
const CHIP_SUFFIX = {
  kit: 'Kit problem',
  needsYou: 'Needs you',
  /** A running campaign or task run: verified/total or done/total. */
  count: /^\d[\d,]*\/\d[\d,]*$/u,
} as const
/** The longest suffix the chip can draw (a run before its tasks: the phase name); drawn into the chip to measure it. */
const CHIP_LONGEST = 'Implementation'

interface ChipRead { clipped: boolean; room: number | null; text: string; suffix: string; selected: boolean }

/**
 * The AIDLC chip of the foreground strip: whether its title span (or its tab) is marked `data-dockkit-tab-clipped`,
 * how far the last text of `.aidlc-live` ends before the title span right edge, the chip text (its text nodes joined
 * with a space) and the live suffix alone. `force` writes that text into the live part first (its own text node, so
 * the next render of the chip still owns it). Null when the strip shows no AIDLC chip.
 */
async function chipRead(page: Page, force?: string): Promise<ChipRead | null> {
  return await page.evaluate(([right, forced]) => {
    const chip = document.querySelector(`${right} [data-dockkit-tab] [data-dockkit-tab-title] [data-aidlc-chip]`)
    const title = chip?.closest('[data-dockkit-tab-title]')
    const tab = chip?.closest('[data-dockkit-tab]')
    const live = chip?.querySelector('.aidlc-live')
    if (!chip || !title || !tab || !live) return null
    if (forced !== null) {
      const node = [...live.childNodes].find(n => n.nodeType === 3)
      if (node) { if (node.nodeValue !== forced) node.nodeValue = forced } else live.append(forced)
    }
    const box = title.getBoundingClientRect()
    if (box.width === 0) return null
    const texts: string[] = []
    let last: Node | null = null
    const walker = document.createTreeWalker(chip, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = (n.textContent ?? '').replace(/\s+/gu, ' ').trim()
      if (t === '') continue
      texts.push(t)
      if (live.contains(n)) last = n
    }
    let room: number | null = null
    if (last) {
      const range = document.createRange()
      range.selectNodeContents(last)
      room = Math.round(box.right - range.getBoundingClientRect().right)
    }
    return {
      clipped: tab.hasAttribute('data-dockkit-tab-clipped') || title.hasAttribute('data-dockkit-tab-clipped'),
      room, text: texts.join(' '), suffix: (live.textContent ?? '').replace(/\s+/gu, ' ').trim(),
      selected: tab.getAttribute('aria-selected') === 'true',
    }
  }, [RIGHT, force ?? null] as const)
}

/**
 * Judges the chip with the AIDLC tab active (its close showing), inactive, and inactive with the pointer on it:
 * (a) not marked clipped, (b) the last live text ends at least CHIP_ROOM_PX before the title span edge, (c) the text
 * is "AIDLC" plus the suffix `want`. The tab is made inactive through another tab of the strip (a Start tab opened
 * with the strip "+" and closed again when there is none) and selected again after. Polls in real time and never
 * moves the page clock (the scripted cases keep it paused). `force`: see chipRead.
 */
async function expectChipWhole(page: Page, want: string | RegExp, what: string, force?: string): Promise<void> {
  const tabs = page.locator(`${RIGHT} [data-dockkit-tab]`)
  const mine = tabs.filter({ has: page.locator('[data-aidlc-chip]') }).first()
  const other = tabs.filter({ hasNot: page.locator('[data-aidlc-chip]') }).first()
  const failures: string[] = []
  const look = async (state: string, selected: boolean): Promise<void> => {
    // two equal reads 100 ms apart: the strip has settled after the click or the hover
    let prev = ''
    await realWait(async () => {
      const now = JSON.stringify(await chipRead(page, force))
      const same = now === prev && now !== 'null'
      prev = now
      return same
    }, `${what}: the chip settles (${state})`, 5_000).catch(() => undefined)
    const c = await chipRead(page, force)
    if (c === null) { failures.push(`${state}: no AIDLC chip drawn in the strip`); return }
    const suffixOk = typeof want === 'string' ? c.suffix === want : want.test(c.suffix)
    if (c.selected !== selected) failures.push(`${state}: the AIDLC tab is ${c.selected ? 'selected' : 'not selected'}`)
    if (c.clipped) failures.push(`${state}: marked data-dockkit-tab-clipped ("${c.text}")`)
    if (c.room === null || c.room < CHIP_ROOM_PX) failures.push(`${state}: "${c.text}" ends ${String(c.room)} px before the title edge (need ${String(CHIP_ROOM_PX)})`)
    if (!suffixOk || c.text !== `AIDLC ${c.suffix}`) failures.push(`${state}: the chip reads "${c.text}", expected "AIDLC ${String(want)}"`)
  }
  await mine.hover()
  await look('active', true)
  // the AIDLC tab is usually the only chip: the strip "+" opens a Start tab beside it, which takes the selection
  const added = await other.count() === 0
  if (added) await page.locator(`${RIGHT} [data-dockkit-add-tab]`).first().click()
  else await other.click()
  await page.mouse.move(0, 0)
  await look('inactive', false)
  await mine.hover()
  await look('inactive, hovered', false)
  await mine.click()
  await realWait(() => page.locator(BODY).first().isVisible(), `${what}: the AIDLC tab body after selecting the tab again`, 10_000)
  await look('active, beside another tab', true)
  if (added) {
    // leave the strip as it was found
    await other.hover()
    await other.locator('[data-dockkit-tab-close]').click()
    await realWait(async () => await other.count() === 0, `${what}: the added Start tab closes`, 5_000)
  }
  await page.mouse.move(0, 0)
  expect(failures, `${what}: the dock tab chip (requests/A20.md item 28)`).toEqual([])
}

describe(TITLE.main, () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: WebConsoleTripwire
  let log: PageLog
  let watch: ModelWatch
  const requests: Request[] = []

  beforeAll(async () => {
    if (MODE === 'refresh') mkdirSync(SNAPSHOT_DIR, { recursive: true })
    scaffold = await launchWebScaffold({ extraOverlayPath: OVERLAY })
    await assertAidlcHostActive(scaffold)   // the real cause first: the host entry must be up (bundle row)
    watch = new ModelWatch(scaffold)
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    log = new PageLog(page)
    page.on('request', (request) => { requests.push(request) })
    // The page clock flows normally here; each scripted case pauses it before its own navigation.
    await page.clock.install()
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  for (const c of SCRIPTED) {
    it(TITLE.scripted(c.golden), async () => {
      onTestFailed(() => saveFailureShot(page, `web-e2e-aidlc-${c.golden}`))
      await settle(page)
      try {
        const start = requests.length
        const from = log.mark()
        // freeze page time BEFORE the navigation: nothing of the script runs except through clock.wait's steps
        await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1_000)
        const clock = new PausedClock(page)
        const step = (cond: () => Promise<boolean>, what: string, timeoutMs?: number): Promise<void> =>
          until(page, log, from, clock.wait, cond, what, timeoutMs)
        await page.goto(scenarioUrl(page.url(), c.scn, c.params), { waitUntil: 'domcontentloaded' })
        await step(async () => await shown(page, COMPOSER).count() > 0, 'composer', 30_000)
        await openPane(page, clock.wait).catch(async (error: unknown) => {
          throw new Error(`${messageOf(error)}; location.search=${JSON.stringify(await page.evaluate(() => location.search).catch(() => '?'))}\n  ${await report(page, log, from)}`)
        })
        await waitScriptedPane(page, log, from, clock.wait)
        // a known layout whatever an earlier case or the persisted dock mode left: docked, or full screen when asked
        await setFullscreen(page, c.full, clock.wait)
        await step(async () => (await paneState(page)).screen === c.screen, `screen ${c.screen}`, 10_000)
        if (c.now !== null) await step(async () => (await paneState(page)).now === c.now, `Now card ${c.now}`, 10_000)
        expect(await page.locator(DEV_PANE).count(), 'the scripted pane is mounted').toBe(1)
        expect(clock.used, 'page time since the scripted mount stays under the step delay').not.toBeNull()
        expect(clock.used!).toBeLessThanOrEqual(STEP_BUDGET_MS)
        expect(await page.locator(LANDMARK).count()).toBe(SCRIPTED_LANDMARK)
        await expectNotLoadFail(page, log, from)
        const snapshot = normalizePane(await captureStableAria(page, PANE, scaffold.workspaceCwd))
        await compareOrRefreshGolden(join(SNAPSHOT_DIR, `${c.golden}.expected.md`), snapshot, MODE)
        expect(networkViolations(requests.slice(start), page.url(), 'scripted')).toEqual([])
        if (c.chip !== null) {
          await expectChipWhole(page, CHIP_SUFFIX[c.chip], c.golden)
          // the longest suffix (a run before its tasks shows the phase name), measured in the same strip
          if (c.golden === 'scripted-docked') await expectChipWhole(page, CHIP_LONGEST, `${c.golden}, longest suffix`, CHIP_LONGEST)
          expect(networkViolations(requests.slice(start), page.url(), 'scripted'), 'no request from switching tabs').toEqual([])
        }
        if (c.golden === 'scripted-approval') {
          // the person's approval: buttons answer, the toast confirms, the gate closes (the scripted 700 ms "Approving")
          await page.clock.resume()
          await page.locator(PANE).getByRole('button', { name: COPY.approve, exact: true }).click()
          await until(page, log, from, realWait, async () => await page.locator(PANE).getByText(COPY.approvedToast).count() > 0, 'approval toast', 5_000)
          await until(page, log, from, realWait, async () => (await paneState(page)).now !== 'approval', 'approval gate closes', 5_000)
        }
        expect(tripwire.pageErrors).toEqual([])
        expect(watch.modelCalls, 'the scripted source makes no model call').toBe(0)
      } finally {
        await settle(page)
      }
    }, 90_000)
  }

  it(TITLE.realOff, async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-aidlc-real'))
    await settle(page)
    try {
      const start = requests.length
      const from = log.mark()
      const step = (cond: () => Promise<boolean>, what: string, timeoutMs = 15_000): Promise<void> =>
        until(page, log, from, realWait, cond, what, timeoutMs)
      await page.goto(scenarioUrl(page.url(), null), { waitUntil: 'load' })
      await shown(page, COMPOSER).waitFor({ timeout: 30_000 })
      // a command creates the session without any model call; AIDLC stays off
      await runAidlc(page, watch, 'status')
      await openPane(page, realWait).catch(async (error: unknown) => { throw new Error(`${messageOf(error)}\n  ${await report(page, log, from)}`) })
      await setFullscreen(page, false, realWait)
      await step(async () => (await paneState(page)).screen === 'off', 'screen off')
      expect(await page.locator(DEV_PANE).count(), 'the real source, not the scripted one').toBe(0)
      expect(await page.locator(LANDMARK).count()).toBe(1)
      expect(await page.locator(PANE).getByRole('button', { name: COPY.turnOn, exact: true }).count()).toBe(1)
      await expectNotLoadFail(page, log, from)
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'real-off.expected.md'), normalizeRealPane(await captureStableAria(page, PANE, scaffold.workspaceCwd)), MODE)

      await runAidlc(page, watch, 'on')
      await step(async () => (await paneState(page)).screen === 'notSetUp', 'screen notSetUp', 30_000)
      const workspace = join(scaffold.workspaceCwd, 'workspace')
      expect(existsSync(join(workspace, 'aidlc'))).toBe(false)
      // the preview's answer is the toast with the file counts per top folder: absent before the click
      const toast = page.locator(PANE).locator(TOAST).first()
      const toastText = async (): Promise<string> => (await toast.innerText().catch(() => '')).trim()
      expect(await toastText()).not.toMatch(PREVIEW_TOAST)
      await page.locator(PANE).getByRole('button', { name: COPY.preview, exact: true }).click()
      // owner decision 3: the preview lists the files, nothing under the workspace is written before the click
      await step(async () => PREVIEW_TOAST.test(await toastText()), 'the setup preview toast', 30_000)
      expect(readdirSync(workspace).filter(name => !name.startsWith('.'))).toEqual([])
      expect(await page.locator(PANE).getByRole('button', { name: COPY.setUp, exact: true }).count()).toBe(1)
      await expectNotLoadFail(page, log, from)
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'real-not-set-up.expected.md'), normalizeRealPane(await captureStableAria(page, PANE, scaffold.workspaceCwd)), MODE)
      expect(networkViolations(requests.slice(start), page.url(), 'real')).toEqual([])
      await watch.expectNone(page)
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } finally {
      await settle(page)
    }
  }, 120_000)

  // MASTER-PLAN A.8b: Light is preselected on the setup card, Balanced chosen through "Change" is what setup writes
  // (the path L1 leaves to this test), and the layer opened from the gear saves one gate: the confirm step when it
  // goes Off, only that key's line of aidlc/aidlc.config.toml changes, the pane reflects it, the transcript card is
  // written, and a save makes no model call. Goldens: the layer, its confirm step, the pane after the save.
  it(TITLE.settings, async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-aidlc-settings'))
    await settle(page)
    try {
      const start = requests.length
      const from = log.mark()
      const step = (cond: () => Promise<boolean>, what: string, timeoutMs = 15_000): Promise<void> =>
        until(page, log, from, realWait, cond, what, timeoutMs)
      await page.goto(scenarioUrl(page.url(), null), { waitUntil: 'load' })
      await shown(page, COMPOSER).waitFor({ timeout: 30_000 })
      await runAidlc(page, watch, 'on')
      await openPane(page, realWait).catch(async (error: unknown) => { throw new Error(`${messageOf(error)}\n  ${await report(page, log, from)}`) })
      await setFullscreen(page, false, realWait)
      await step(async () => (await paneState(page)).screen === 'notSetUp', 'screen notSetUp', 30_000)
      const workspace = join(scaffold.workspaceCwd, 'workspace')
      const configPath = join(workspace, 'aidlc', 'aidlc.config.toml')
      expect(existsSync(join(workspace, 'aidlc')), 'nothing written before the setup click').toBe(false)
      const pane = page.locator(PANE)
      const layer = page.locator(SETTINGS_LAYER).first()

      // the setup card: Light by default (A.8 "Default for new repos"), changed to Balanced through "Change"
      await step(async () => await pane.getByText(/\bLight\b/u).count() > 0, 'the setup card preset line names Light')
      await pane.getByRole('button', { name: SETTINGS.change }).or(pane.getByRole('link', { name: SETTINGS.change })).first().click()
      await step(() => layer.isVisible(), 'the settings layer from the setup card "Change"')
      await step(() => settingsLoaded(layer), 'the settings layer read the settings (preset cards drawn)')
      expect(await layer.getAttribute('aria-label')).toMatch(SETTINGS.layer)
      expect(await checkedPreset(layer), 'Light is preselected').toBe('Light')
      await layer.getByRole('radio', { name: /^Balanced\b/u }).first().click()
      // the layer's state goes through the pane's frame gate (useFrameState): the radios change one frame later
      await step(async () => await checkedPreset(layer) === 'Balanced', 'the Balanced card is checked after its click', 5_000)
      await layer.getByRole('button', { name: SETTINGS.save, exact: true }).click()
      await step(async () => !(await layer.isVisible()), 'the layer closes after Save on the setup card')
      await step(async () => await pane.getByText(/\bBalanced\b/u).count() > 0, 'the setup card preset line names Balanced')
      expect(existsSync(join(workspace, 'aidlc')), 'the choice is held in the setup card: still nothing written').toBe(false)
      await pane.getByRole('button', { name: COPY.setUp, exact: true }).click()
      await step(async () => existsSync(configPath), 'setup wrote aidlc/aidlc.config.toml', 90_000)
      await step(async () => (await paneState(page)).screen === 'pane', 'the pane after setup', 60_000)
      const written = readFileSync(configPath, 'utf8')
      expect({ profile: kitValue(written, '', 'profile'), mode: kitValue(written, 'adoption', 'mode') }, 'setup wrote the Balanced preset').toEqual({ profile: 'standard', mode: 'assisted' })

      // the layer from the header gear on the set-up repo
      const calls = watch.modelCalls
      await pane.getByRole('button', { name: SETTINGS.gear, exact: true }).click()
      await step(() => layer.isVisible(), 'the settings layer from the header gear')
      await step(() => settingsLoaded(layer), 'the settings layer read the settings (preset cards drawn)')
      expect(await checkedPreset(layer)).toBe('Balanced')
      expect(await layer.getByText(SETTINGS.footer, { exact: true }).count()).toBe(1)
      await expectNotLoadFail(page, log, from)
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'real-settings.expected.md'), normalizeRealSettings(await captureStableAria(page, SETTINGS_LAYER, scaffold.workspaceCwd)), MODE)
      const validation = layer.getByRole('radiogroup', { name: /^Validation\b/u }).first()
      expect(await validation.getByRole('radio', { name: 'Warns', exact: true }).isChecked(), 'Balanced: Validation warns').toBe(true)
      await validation.getByRole('radio', { name: 'Off', exact: true }).click()
      // frame-gated like the preset click above: wait for the radio and the preset to follow
      await step(async () => await validation.getByRole('radio', { name: 'Off', exact: true }).isChecked()
        && await checkedPreset(layer) === 'Custom', 'a value off the preset reads Custom', 5_000)
      const before = readFileSync(configPath, 'utf8')
      await layer.getByRole('button', { name: SETTINGS.save, exact: true }).click()
      // a gate going Off asks first, and nothing is written until the person confirms
      await step(async () => await layer.getByText(SETTINGS.confirmQuestion, { exact: true }).count() > 0, `the confirm step "${SETTINGS.confirmQuestion}"`)
      expect(readFileSync(configPath, 'utf8'), 'nothing written before the confirm').toBe(before)
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'real-settings-confirm.expected.md'), normalizeRealSettings(await captureStableAria(page, SETTINGS_LAYER, scaffold.workspaceCwd)), MODE)
      const eventsBefore = watch.events.length
      const cards = (): SessionEvent[] => watch.events.slice(eventsBefore).filter(event => isAidlcNotice(event, SETTINGS.cardSummary))
      await layer.getByRole('button', { name: SETTINGS.confirm }).first().click()
      await step(async () => log.aidlc.slice(from.aidlc).some(entry => entry.line === CONFIG_SAVED), 'POST /api/aidlc/config answered 200', 30_000)
      await step(async () => readFileSync(configPath, 'utf8') !== before, 'the save wrote aidlc/aidlc.config.toml', 30_000)
      const changed = changedLines(before, readFileSync(configPath, 'utf8'))
      expect(changed, 'only the gate line changed (same lines, same line endings)').not.toBeNull()
      expect(changed!.map(({ table, line }) => ({ table, line: line.replace(/\s*#.*$/u, '').replace(/\s+/gu, ' ').trim() }))).toEqual([{ table: 'gates', line: 'validation = "off"' }])
      // the pane re-reads the snapshot: the Validation pip reads off; the save left a transcript card
      await step(async () => /, off in this profile$/u.test((await pane.locator('[aria-label^="G-VAL "]').first().getAttribute('aria-label', { timeout: 1_000 })) ?? ''), 'the pane shows Validation off in this profile', 15_000)
      await step(async () => !(await layer.isVisible()), 'the layer closes after the save')
      // the transcript card, from the durable log: one notice of the save that lists only the one change
      const card = await eventually(() => cards()[0], `the transcript card "${SETTINGS.cardSummary}" in the session log`, 15_000)
        .catch((error: unknown) => {
          // name the owner when the notice only reached the idle agent's inbox (requests/A23.md, A10 and A11)
          const queued = watch.events.slice(eventsBefore).some(event => isQueuedAidlcNotice(event, SETTINGS.cardSummary))
          throw new Error(queued
            ? `${messageOf(error)}: card queued in the agent inbox (agent.inject on an idle agent), never written to the session log: A10 runtime.ts card()`
            : messageOf(error))
        })
      expect(messageText(card), 'the transcript card lists only the one change').toBe(SETTINGS.cardText)
      // and as the transcript draws it: a collapsed row showing the summary; a click on the row opens the full text
      const noticeSummary = page.locator(TRANSCRIPT_NOTICE.summary).filter({ visible: true })
        .filter({ hasText: new RegExp(`^\\s*${escapeRegExp(SETTINGS.cardSummary)}\\s*$`, 'u') })
      await step(async () => await noticeSummary.count() > 0, `the transcript row "${SETTINGS.cardSummary}"`, 15_000)
      expect(await noticeSummary.count(), 'one transcript row of the save').toBe(1)
      const noticeRow = noticeSummary.first().locator(TRANSCRIPT_NOTICE.row)
      const noticeBody = noticeRow.locator('xpath=..').locator(TRANSCRIPT_NOTICE.body)
      expect(await noticeBody.count(), 'the card body is drawn only when its row is open').toBe(0)
      await noticeRow.click()
      await step(async () => await noticeRow.getAttribute('aria-expanded', { timeout: 1_000 }) === 'true', 'the transcript row opens on a click', 5_000)
      await step(async () => await noticeBody.count() > 0
        && ((await noticeBody.first().textContent({ timeout: 1_000 })) ?? '').replace(/\s+/gu, ' ').includes(SETTINGS.cardText),
      `the opened row shows "${SETTINGS.cardText}"`, 5_000)
      await expectNotLoadFail(page, log, from)
      // the pane's polite live region (Pane.tsx `live`) keeps the last merged announcement, and the model flushes at
      // most one every 5 s: the capture waits until it has spoken, so the golden holds that line on every run
      await step(async () => ((await pane.locator('[data-aidlc-id="live"]').first().textContent({ timeout: 1_000 })) ?? '').trim().length > 0,
        'the pane announced its state (polite live region)', 15_000)
      const savedSnapshot = normalizeRealSettings(await captureStableAria(page, PANE, scaffold.workspaceCwd), true)
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'real-settings-saved.expected.md'), savedSnapshot, MODE)
      expect(watch.modelCalls - calls, 'a settings save makes no model call').toBe(0)
      expect(cards().map(messageText), 'exactly one new transcript card of the save').toEqual([SETTINGS.cardText])
      await watch.expectNone(page)
      expect(networkViolations(requests.slice(start), page.url(), 'real')).toEqual([])
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } finally {
      await settle(page)
    }
  }, 240_000)
})

describe(TITLE.kitDescribe, () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: WebConsoleTripwire
  let log: PageLog
  let watch: ModelWatch
  let overlayDir: string
  /** The empty kit folder; its path (per run: the process id) is replaced by a token in the golden. */
  let emptyKit: string
  const requests: Request[] = []

  beforeAll(async () => {
    // the kitPath setting points at an empty folder (L4's case, keyless): the overlay is written per run. It repeats
    // the shared overlay's autoStart/autoResume (merge or replace, the same settings); those keep runs from starting by
    // detection or on a restart, not on /aidlc on (see the seeded copy below).
    overlayDir = join(tmpdir(), `cortex-web-e2e-aidlc-kit-${process.pid}`)
    emptyKit = join(overlayDir, 'empty-kit')
    mkdirSync(emptyKit, { recursive: true })
    const overlay = join(overlayDir, 'kit-broken.overlay.yml')
    writeFileSync(overlay, [
      '- id: aidlc',
      '  config:',
      `    kitPath: '${emptyKit.replaceAll('\\', '/').replaceAll("'", "''")}'`,
      "    autoStart: 'off'",
      '    autoResume: false',
      '',
    ].join('\n'))
    scaffold = await launchWebScaffold({ extraOverlayPath: [OVERLAY, overlay] })
    await assertAidlcHostActive(scaffold)   // the real cause first: the host entry must be up (bundle row)
    watch = new ModelWatch(scaffold)
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    log = new PageLog(page)
    page.on('request', (request) => { requests.push(request) })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    // a workspace that already has lifecycle files, so tier 1 data shows next to the problem card. /aidlc on starts a
    // goal round whenever the plan has an open task (loop.ts start, MASTER-PLAN A.3 step 1; a broken kit blocks
    // nothing), which is a model call; the COPY therefore has its one task closed, so AIDLC turns on "Waiting for a
    // request" and no goal round starts. The task is still drawn, as a Complete row.
    cpSync(SEEDED, join(scaffold.workspaceCwd, 'seeded'), { recursive: true })
    closeSeededTasks(join(scaffold.workspaceCwd, 'seeded'))
    await connectFreshWorkspace(page, scaffold.workspaceCwd, 'seeded')
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (overlayDir !== undefined) rmSync(overlayDir, { recursive: true, force: true })
  })

  it(TITLE.kit, async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-aidlc-real-kit'))
    await settle(page)
    try {
      const from = log.mark()
      const step = (cond: () => Promise<boolean>, what: string, timeoutMs = 15_000): Promise<void> =>
        until(page, log, from, realWait, cond, what, timeoutMs)
      await runAidlc(page, watch, 'on')
      await openPane(page, realWait).catch(async (error: unknown) => { throw new Error(`${messageOf(error)}\n  ${await report(page, log, from)}`) })
      await setFullscreen(page, false, realWait)
      // the HOST's kit card (host/runtime.ts), not the pane's own loadfail card, which also has kind problem
      await step(async () => {
        const s = await paneState(page)
        return s.now === 'problem' && s.title === COPY.kitTitle
      }, `Now card "${COPY.kitTitle}"`, 60_000)
      await expectNotLoadFail(page, log, from)
      const pane = page.locator(PANE)
      expect(await page.locator(LANDMARK).count()).toBe(1)
      const now = pane.locator(NOW)
      expect(await now.getByRole('button', { name: COPY.retryKit, exact: true }).count()).toBe(1)
      expect(await now.getByRole('button', { name: COPY.showKit, exact: true }).count()).toBe(1)
      expect((await paneState(page)).acts, "the kit card's buttons").toEqual([ACT.retryKit, ACT.showKit])
      // tier 1: tasks parsed in TypeScript are still listed (the closed seeded task as a Complete row).
      // The row's number cell and title share one element (Lane.tsx `.who`: "2" + "Port the parser module").
      const taskTitle = seededTaskTitle()
      const taskRow = new RegExp(`^\\s*\\d+\\s*${escapeRegExp(taskTitle)}\\s*$`, 'u')
      await step(async () => await pane.getByText(taskRow).count() > 0, `tier 1 task row "<n>${taskTitle}"`, 15_000)
      await step(async () => await pane.getByText(TASKS_COMPLETE).count() > 0, 'tier 1 task count "<n> of <m> tasks complete"', 15_000)
      // No gate result from the kit, which never answered: the task row counts no passed gate. The phase track does
      // read "passed" up to Audit, but that is tier 1, not the kit: every task is closed, so the host loop puts the run
      // at Audit (host/loop/state.ts currentPhase) and the pane draws each phase before the current one as passed
      // when it has no gate result (pane/model/model.ts trackView).
      const taskButton = pane.getByRole('button', { name: new RegExp(`${escapeRegExp(taskTitle)}\\b.*\\b0 of \\d+ gates passed\\b`, 'u') })
      expect(await taskButton.count(), 'the task row counts no gate passed (no kit result is drawn as passed)').toBe(1)
      const kitSnapshot = normalizeRealPane(
        await captureStableAria(page, PANE, scaffold.workspaceCwd, { replacements: kitPathTokens(emptyKit) }),
        true,
      )
      // checked BEFORE the golden, so a refresh never freezes a time drawn blank (requests/A23.md, A03)
      expect(blankTimes(kitSnapshot), 'times drawn blank while the kit never answered: A03 pane/model fmtClock(c.asOfMs) with no as-of time (model.ts, tasks.ts); see requests/A23.md').toEqual([])
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'real-kit-problem.expected.md'), kitSnapshot, MODE)
      await expectChipWhole(page, CHIP_SUFFIX.kit, 'real-kit-problem')
      // the composer stays usable while the kit is broken
      await runAidlc(page, watch, 'status')
      await realWait(() => shown(page, COMPOSER).isEditable(), 'composer editable', 10_000)
      expect(networkViolations(requests, page.url(), 'real')).toEqual([])
      await watch.expectNone(page)
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } finally {
      await settle(page)
    }
  }, 150_000)
})

// Last, so a refresh run has written every golden before the inventory is compared.
describe(TITLE.goldensDescribe, () => {
  it.skipIf(MODE === 'record')(TITLE.inventory, async () => {
    // a missing golden is named first: in a refresh run its case failed before its snapshot; in a replay run the
    // folder was never refreshed (run once with CORTEX_SNAPSHOT=refresh after every case passes, then review them)
    const missing = GOLDENS.filter(name => !existsSync(join(SNAPSHOT_DIR, name))).map(goldenWriter)
    expect(missing, MODE === 'refresh'
      ? 'goldens not written by this refresh run (their case failed before its snapshot; see that case)'
      : 'goldens missing from apps/web/tests/expected/aidlc-pane (refresh them once with CORTEX_SNAPSHOT=refresh)').toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, GOLDENS)
  })
})
