/**
 * The real `PaneActions` (MASTER-PLAN A.4, A.5 items 5 to 7): every action is one same-origin POST that
 * answers `{ ok, rev }`; the pane keeps the button disabled until a snapshot at that rev arrives (the
 * pane's rule, A.5 item 5) and never patches its own state. Verdicts never come from here: an approval
 * names the open approval and its one-time nonce, and the host re-checks it and runs the kit's own human
 * command (A.5 item 7). The lazy reads (task, document, requirement, unit evidence, setup preview) are
 * validated against the contract before the pane sees them.
 *
 * "Continue" and "Raise the limit and resume" (A.3 steps 2 and 11) are `resumeRun({ continue })` and
 * `resumeRun({ raiseLimit })`: one POST to `run/resume`. For Continue the body carries the failed turn the
 * main chat's own Continue addresses (the Session's `conversationContinuation` view, B24 #7358: the
 * `turn/end` seq of a continuable failure, or null), so the host can refuse a stale one (a number that is
 * no longer its eligible seq); null means this browser saw none yet and the host's own eligibility
 * decides. The host queues the session's own continuation (the Session Controller's empty prompt, the
 * same path as the main chat's Continue), then resumes the goal. The pane never invents a retry of its
 * own. Raise the limit is a person's click only and carries no seq.
 *
 * One POST per distinct request (route plus the whole body) at a time, for every action route. The window
 * is the pane's own in-flight rule (A.5 item 5), not just the time on the wire: a second identical click
 * gets the first one's promise and answer, without a POST, while the request is on the wire and, after an
 * `{ ok: true, rev }` answer, until the feed holds a snapshot at that rev or later, `IN_FLIGHT_MS` (10 s)
 * pass, or the feed is disposed, whichever comes first. The local host answers in a few ms, well inside the
 * 100 to 250 ms between the two clicks of a double click, so ending the window at the answer would still
 * post twice. A failed answer (`{ ok: false }`) or a rejection ends the window at once: the next click posts
 * again. So a double click never queues two continuations, raises the limit twice or spends a nonce twice.
 *
 * A refusal is never silent and never leaves a dead button (live scenario L5: a 409 `closed` on Approve):
 * the host's own `{ ok: false, code, message }` goes back to the pane, which shows the message and enables
 * the button again; and because a refusal means the pane's picture was not the host's (an approval already
 * closed, a nonce replaced after a restart, a run that moved on), the whole snapshot is read again at once,
 * so the card either goes away or carries the approval and nonce the next click needs. A failure that never
 * reached the host (`network`) reads nothing: the connection watch owns that case.
 *
 * Per-repo settings (A.8b): `loadConfig` reads `GET config` (validated), `saveConfig` posts the whole set of
 * values with the single-use nonce and the file digest of the read the person edited (the host refuses a
 * reused nonce or a changed file), then reads the whole snapshot again so the gate track, rings and Facts
 * show the new states at once. A RepoConfig is spent by one save: a second save needs a new `loadConfig`.
 * A repo that is not set up has no file to save: its choice goes with the setup consent (`setup(false,
 * values)`), and the preview can show it (`setup(true, values)`). A change of the mode adds files to the repo,
 * so the settings layer first asks `previewMode(mode)` (`GET config?preview=<mode>`, writes nothing) and shows
 * the list before it saves; a failed preview rejects with the message to show and nothing is saved.
 *
 * Nothing fails silently: a request that never reached Cortex carries the product's own sentence
 * (`wire.ts`), an answer the contract does not accept reads `WIRE.badAnswer` (the mismatch itself is logged), and "Turn on now" resolves to the failure text (or null), so the pane can show it; the
 * console line stays for the log.
 */

import { validateRepoConfig, validateRepoConfigValues, validateRequirementDetail, validateSetupPlan, validateTaskDetail, validateUnitEvidence } from '../contract/index.js'
import type { ActionResult, Approval, ConfigMode, PaneActions, RepoConfig, RepoConfigValues, RequirementDetail, SetupPlan, TaskDetail, UnitEvidence, Validation } from '../contract/index.js'
import type { SessionFeed, Timers } from './feed.js'
import { IN_FLIGHT_MS } from '../pane/components/shell/actions.js'
import { WIRE } from './strings.js'
import { apiUrl, getJson, getText, messageOf, NETWORK_CODE, postAction, ROUTES, WireError, type FetchLike } from './wire.js'

export interface ActionDeps {
  sessionId: string
  fetch: FetchLike
  feed: SessionFeed
  /** Run a slash command in the Session (`ctx.remote.commands.execute`); resolves to an error text or null. */
  execute(line: string): Promise<string | null>
  /** Open a `cortex-resource://` address beside the pane. */
  openResource(address: string): void
  /** The Session's workspace root, when the client knows it. */
  cwd(): string | undefined
  /** The pane is full screen (the mini chat is on screen). */
  isFullscreen(): boolean
  /** Focus the mini chat field (full screen). */
  focusMiniChat(): void
  /** Focus the main composer, or the question composer that stands in for it (docked). */
  focusMainComposer(): void
  /** Open a child agent's own conversation. */
  openSession(sessionId: string): void
  /** Where a failure nobody awaits is reported (console in the app). */
  warn?(message: string): void
  /** The clock of the in-flight window (absent: the feed's own timers). */
  timers?: Timers
}

/* ---------------------------------------------------------------- file addresses */

const FILE_PREFIX = 'cortex-resource://file/'
const encodeSegment = (s: string): string => encodeURIComponent(s).replace(/%3A/giu, ':')
const encodePath = (p: string): string => p.split('/').map(encodeSegment).join('/')
const isAbsolute = (p: string): boolean => p.startsWith('/') || /^[A-Za-z]:\//u.test(p)

/**
 * The resource address of a workspace path, as `@cortex/util-workspace-path` `fileAddressFor` spells it: a
 * relative path, or an absolute one inside the workspace, is addressed under the Session's scope; any
 * other absolute path keeps its absolute spelling in the same Session's address.
 */
export function fileAddressFor(sessionId: string, cwd: string | undefined, path: string): string {
  let p = path.replace(/\\/gu, '/')
  if (isAbsolute(p) && cwd !== undefined && cwd !== '') {
    const root = cwd.replace(/\\/gu, '/').replace(/\/+$/u, '')
    if (p === root) p = ''
    else if (p.startsWith(`${root}/`)) p = p.slice(root.length + 1)
  }
  p = p.replace(/^(?:\.\/)+/u, '')
  return `${FILE_PREFIX}session/${encodeSegment(sessionId)}/${encodePath(p)}`
}

/* ---------------------------------------------------------------- actions */

/**
 * A validated answer, or a failure in the product's words: the person reads `WIRE.badAnswer`; which answer
 * it was and what did not match the contract go to the console only.
 */
function checked<T>(v: Validation<T>, what: string): T {
  if (v.ok) return v.value
  console.warn(`AIDLC: the ${what} answer did not match the contract: ${v.problems.slice(0, 3).join('; ')}`)
  throw new WireError(200, 'bad-body', WIRE.badAnswer)
}

const failed = (e: unknown): ActionResult => ({ ok: false, code: e instanceof WireError ? e.code : NETWORK_CODE, message: messageOf(e) })

/**
 * The real actions: the contract's `PaneActions` (A.8b `loadConfig`, `saveConfig`, `setup(preview, choice?)`
 * included), with the optional `previewMode` always there and a `turnOn` that tells how it went: it resolves
 * to the failure text to show, or null when AIDLC was turned on (it never rejects).
 */
export type ClientPaneActions = Omit<PaneActions, 'turnOn' | 'previewMode'> & {
  turnOn(): Promise<string | null>
  previewMode(mode: ConfigMode): Promise<SetupPlan>
}

const refused = (code: string, message: string): ActionResult => ({ ok: false, code, message })

export function createPaneActions(d: ActionDeps): ClientPaneActions {
  const session = d.sessionId
  // one POST per distinct request at a time, until the pane's in-flight rule ends (file doc block): a second
  // identical click shares the first one's promise and answer (the main chat's Continue has the same guard,
  // B24 #7358)
  const timers = d.timers ?? d.feed.clock
  const inflight = new Map<string, Promise<ActionResult>>()
  /** Keep `drop` pending until the feed holds a snapshot at `rev` or later, IN_FLIGHT_MS pass or the feed ends. */
  const holdUntil = (rev: number, drop: () => void): void => {
    const feed = d.feed
    const landed = (): boolean => feed.isDisposed || (feed.get().snapshot?.rev ?? -1) >= rev
    if (landed()) { drop(); return }
    let done = false
    let unsubscribe: () => void = () => undefined
    let unregister: () => void = () => undefined
    let timer: unknown = null
    const end = (): void => {
      if (done) return
      done = true
      unsubscribe(); unregister()
      if (timer !== null) timers.clearTimeout(timer)
      drop()
    }
    unsubscribe = feed.subscribe(() => { if (landed()) end() })
    unregister = feed.whenDisposed(end)
    if (!done) timer = timers.setTimeout(end, IN_FLIGHT_MS)
  }
  const post = (route: string, body: Record<string, unknown> = {}): Promise<ActionResult> => {
    const payload = { session, ...body }
    const key = `${route} ${JSON.stringify(payload)}`
    const open = inflight.get(key)
    if (open !== undefined) return open
    const drop = (): void => { if (inflight.get(key) === sent) inflight.delete(key) }
    const sent: Promise<ActionResult> = postAction(d.fetch, route, payload).then(
      (res) => {
        if (res.ok) { holdUntil(res.rev, drop); return res }
        drop()
        // the host refused: what the pane shows is not what the host holds, so read it whole again
        if (res.code !== NETWORK_CODE && !d.feed.isDisposed) d.feed.reconnect()
        return res
      },
      (e: unknown) => { drop(); throw e },
    )
    inflight.set(key, sent)
    return sent
  }
  const read = <T>(route: string, query: Record<string, string | number>, validate: (v: unknown) => Validation<T>, what: string): Promise<T> =>
    getJson(d.fetch, apiUrl(route, { session, ...query })).then(v => checked(validate(v), what))
  const warn = d.warn ?? ((m: string) => { console.warn(`AIDLC: ${m}`) })
  // a RepoConfig whose nonce went to the host once: its nonce is used up
  const spent = new WeakSet<RepoConfig>()

  return {
    approve: (a: Approval) => post(ROUTES.approve, { approval: a.id, nonce: a.nonce }),
    requestChanges: (a: Approval, note: string) => post(ROUTES.requestChanges, { approval: a.id, nonce: a.nonce, note }),
    answerInChat: () => { if (d.isFullscreen()) d.focusMiniChat(); else d.focusMainComposer() },
    resumeRun: (opts?: { continue?: boolean; raiseLimit?: boolean }) => post(ROUTES.resume, {
      continue: opts?.continue === true,
      raiseLimit: opts?.raiseLimit === true,
      continuation: opts?.continue === true ? d.feed.continuation : null,
    }),
    retryKit: () => {
      // the pane's "Retry" on the load-failed card and on the kit card: read the whole body again, and ask
      // the host to retry the kit (it closes the kit circuit, A.3 "Failure handling")
      d.feed.retry()
      return post(ROUTES.retryKit)
    },
    stopCampaign: () => post(ROUTES.stopCampaign),
    setup: async (preview: boolean, choice?: RepoConfigValues): Promise<ActionResult | SetupPlan> => {
      if (choice !== undefined) {
        const v = validateRepoConfigValues(choice)
        if (!v.ok) return refused('bad-values', WIRE.badChoice(v.problems.slice(0, 3).join('; ')))
      }
      if (preview) {
        const query: Record<string, string | number> = choice === undefined ? { preview: 1 } : { preview: 1, profile: choice.profile, mode: choice.mode }
        try { return await read(ROUTES.setup, query, validateSetupPlan, 'setup preview') } catch (e: unknown) { return failed(e) }
      }
      const open = d.feed.get().snapshot?.approvals.find(a => a.kind === 'setup') ?? null
      return post(ROUTES.setup, { approval: open?.id ?? null, nonce: open?.nonce ?? null, ...(choice === undefined ? {} : { config: choice }) })
    },
    loadConfig: (): Promise<RepoConfig> => read(ROUTES.config, {}, validateRepoConfig, 'repo settings'),
    saveConfig: async (config: RepoConfig, values: RepoConfigValues): Promise<ActionResult> => {
      if (!config.exists) return refused('not-set-up', WIRE.notSetUp)
      if (config.nonce === null) return refused('no-nonce', WIRE.noNonce)
      if (spent.has(config)) return refused('nonce-used', WIRE.nonceUsed)
      const v = validateRepoConfigValues(values)
      if (!v.ok) return refused('bad-values', WIRE.badValues(v.problems.slice(0, 3).join('; ')))
      spent.add(config)
      const res = await post(ROUTES.config, { nonce: config.nonce, hash: config.hash, values })
      // the gate track, rings, Facts and copy follow the new file at once: read the whole snapshot again
      if (res.ok) d.feed.retry()
      return res
    },
    // GET config?preview=<mode>: the files a change to that mode would add, before anything is written
    previewMode: (mode: ConfigMode): Promise<SetupPlan> => read(ROUTES.config, { preview: mode }, validateSetupPlan, 'mode change preview'),
    turnOn: (): Promise<string | null> => {
      // the command's own answer when it has one; never an empty or missing reason
      const told = (why: string): string => {
        warn(`turning AIDLC on failed: ${why}`)
        const reason = why.trim()
        return reason === '' ? WIRE.turnOnFailedBare : WIRE.turnOnFailed(reason)
      }
      return d.execute('/aidlc on').then(err => (err === null ? null : told(err)), (e: unknown) => told(messageOf(e)))
    },
    openFile: (path: string) => { d.openResource(fileAddressFor(session, d.cwd(), path)) },
    openAgent: (agentId: string) => { d.openSession(agentId) },
    fetchTask: (id: number): Promise<TaskDetail> => read(ROUTES.task, { id }, validateTaskDetail, 'task'),
    fetchDoc: (path: string): Promise<string> => getText(d.fetch, apiUrl(ROUTES.doc, { session, path })),
    fetchRequirement: (id: string): Promise<RequirementDetail> => read(ROUTES.requirement, { id }, validateRequirementDetail, 'requirement'),
    fetchUnit: (id: string): Promise<UnitEvidence> => read(ROUTES.unit, { id }, validateUnitEvidence, 'unit evidence'),
  }
}
