/**
 * The campaign host (package A13): one `CampaignRun` per root session, wired into the core through
 * the registries of E.5 only. It registers the campaign routes (`campaign/stop`, `campaign/unit`),
 * the four model tools, the `/aidlc campaign on | off | offline | online` verbs, the campaign role
 * write-scope provider, a guard rule over the campaign folder and the carried tests, the Now card
 * and body provider (campaign block, task-to-module map, campaign cards), the reminder's campaign
 * stage line and the refresh hooks (agent created: ledger fold and restart; turn end: decision
 * rounds; body changed: design approval and plan detection).
 *
 * Detection (B.1): the campaign track of the scorer runs here, per person's message of a root
 * session, off the turn path, together with the typed "stop campaign" / "start campaign" phrases.
 * A campaign detection appended by anyone else (a `plugin:aidlc/detect` record) also starts the
 * campaign, once.
 *
 * One ledger writer (L14): one live session drives a campaign and a target folder of a workspace.
 * A fork, or a second session or Cortex window on the same workspace, shows the campaign read-only
 * (no recovery append, no claims) and cannot start a second campaign into the same target folder,
 * nor into the folder of any campaign still open on disk. Claims are taken before the first await
 * of a load or a start (R2-4). A fork stays a fork across reopens (its session never made the
 * campaign id, R2-9) until the person takes it over. Views are refreshed from disk every few
 * seconds and say when nothing drives the campaign any more (R2-8); a disposed root agent gives
 * its campaign back (R2-11).
 *
 * Design approval (F.5 item 6, L5): once the inventory drafted the design, the campaign raises its
 * own design approval (approval.ts), whatever the kit preset is, and blocks the goal with the human
 * gate until the person decides, so nothing is ported, written or built before the approval. The
 * person approves from the pane (A11's approve route hands the approval to `designDecision`) or by
 * typing "approve design". When a kit task for the campaign design has an open kit design approval
 * instead, the pane's approval of that task (A11's trace run record) together with a fresh kit
 * verdict approves the campaign as before; a review record in the task file alone never does.
 * After a load the approval, its terms and the pane traces come from the session's own run
 * records, never from the workspace (R2-1), and only from records the host marked (marks.ts, R3-1):
 * a note text that a model or a file could have chosen proves nothing.
 *
 * A stopped campaign is this session's own until it is discarded: "start campaign" loads it back
 * from disk and continues it, with its evidence (R3-1). An open campaign that no live session
 * drives keeps its target files and its folder closed to every agent of the workspace (R3-3).
 *
 * What the orchestrator model may not do (L5, L6, a model that ports the code itself): the guard
 * rule denies writes into the source and target files before the approval and into the target
 * files while the engine translates; the reminder line, `campaign_status` and a notice to a turn
 * still running say so; a unit loop that does not advance is shown as a problem, never as work.
 */

import { join } from 'node:path'
import type { AidlcBody, AidlcLive, AidlcRecords, Detect, Task } from '../../contract/index.js'
import { ACTION_ROUTE_NAMES, NO_SESSION_CODE, READ_ROUTE_NAMES, apiPath, isCampaignRunId } from '../../contract/index.js'
import type { LadderOptions } from '../../campaign/index.js'
import { emptyEvidence, moduleTasks, toUnitEvidence } from '../../campaign/index.js'
import type { BorderlineRequest, IntentResult, WorkspaceSummary } from '../../detect/index.js'
import {
  buildBorderlinePrompt, decideDetection, liftsSuppression, mentionText, parseBorderlineAnswer, parseCampaignPhrase, restartedDetect,
  scoreIntent, stoppedDetect, toDetectRecord,
} from '../../detect/index.js'
import { readResume } from '../../snapshot/index.js'
import type { AgentLike, AidlcHost, BodyContribution, CommandResult, EventLike, GuardCall, GuardVerdict, RouteRequest, SessionLike, WriteCall } from '../internal.js'
import { clip, descendsFrom, textOf } from '../internal.js'
import { workspaceKey } from '../hub.js'
import { fence } from '../loop/actions.js'
import { RUN_CODE, approvalTraceNote, isApprovalTrace } from '../loop/ports.js'
import { FORK_NOTE, OTHER_DRIVER_NOTE } from '../loop/cards.js'
import { WAIVER_NOTE, isWaiverApproval, personTurnedOff, registerCampaignDoneCheck, registerCampaignTerms } from '../loop/campaign-link.js'
import type { CampaignDoneVerdict } from '../loop/campaign-link.js'
import type { Registries } from '../registries.js'
import { campaignApproval, campaignApprovalId, registerCampaignApprovals, registerCampaignViews } from './approval.js'
import type { CampaignDecision, CampaignDecisionResult } from './approval.js'
import { CampaignRun, INDEX_KEY, NETWORK_NOTE, NETWORK_OPEN_NOTE, campaignIdFor, campaignsCollide, isApprovalNote, openCampaignOnDisk, oracleOfNote, otherWindowWriter, pathHolds, suiteOfNote, termsDigest, termsOfNote } from './engine.js'
import type { CampaignDeps, Consent, ConsentChange, RoleWorker } from './engine.js'
import type { CampaignFiles } from './files.js'
import { CampaignGoal, ENGINE_MESSAGES } from './goal.js'
import { bareNote, markNote, readMark } from './marks.js'
import type { NoteSigner } from './marks.js'
import { campaignDesignTask, campaignNow, designRefs, designTaskTitle, openDesignApproval, reminderLine, stoppedIdleNow, stoppedNow } from './now.js'
import type { GoalsPort, SubagentsPort } from './ports.js'
import { noEndPeriod, unitWords } from './ports.js'
import { campaignWriteScope, globMatch, insideWorkspace, isCampaignRole } from './roles.js'
import type { CampaignRole } from './roles.js'
import { BuildLock } from './spawn.js'
import type { ConfinedRunner } from './spawn.js'
import { campaignTools } from './tools.js'

/** How long a workspace summary for scoring is reused. */
export const SUMMARY_TTL_MS = 60_000
/** Body rebuilds of one session are coalesced over this window. */
export const REBUILD_COALESCE_MS = 50
/**
 * The exact note of a finished run record that accepts evidence missing G-VAL (the loop writes it
 * when the person accepts the evidence; request 22c). Any other wording, one that names a waiver
 * included, waives nothing. Defined once, in the loop's leaf (H1-06, H6-23), and re-exported here.
 * Machine-read from stored run records by its exact text: never reword it (notes-frozen.test.ts).
 */
export { WAIVER_NOTE }

/** Is this a finished run record's waiver marker (exactly WAIVER_NOTE, surrounding blanks aside)? */
export function isWaiverNote(note: string | null | undefined): boolean {
  return typeof note === 'string' && note.trim() === WAIVER_NOTE
}

/**
 * R2-12: is this finished run record the waiver? Its `code` decides when the record carries one
 * (`RUN_CODE.waiver`; any other code is no waiver, whatever the note says); a record written before
 * the code existed is read by its note.
 */
export function isWaiver(data: { code?: unknown; note?: unknown } | null | undefined): boolean {
  if (data === null || data === undefined) return false
  if (typeof data.code === 'string') return data.code === RUN_CODE.waiver
  return isWaiverNote(typeof data.note === 'string' ? data.note : null)
}

/** Retries of the design approval check after a kit failure (not a refusal): the backoff of each. */
export const KIT_RETRY_MS: readonly number[] = [5_000, 30_000, 120_000]

/** The guard rule's answers (S2-2). */
export const CAMPAIGN_FOLDER_DENY = 'The campaign folder (ledger, evidence, golden cases) is written only by the campaign engine and its role agents while the campaign runs. Do not change it and do not ask the person to stop the campaign for it. If it looks wrong, say so in your report (campaign_unit, action report) and go on with your own work.'
export const CARRIED_TESTS_DENY = 'The carried tests are the equivalence check of this campaign and stay as approved while it runs. Do not change them and do not ask the person to stop the campaign for it. If it looks wrong, say so in your report (campaign_unit, action report) and go on with your own work.'
/** The card when a second session asks for a campaign into a target folder another session drives. */
export const SECOND_WRITER_TEXT = 'A campaign already runs in this workspace in another session or Cortex window, into the same target folder. Stop it there, or continue the work in that session; a second campaign here would translate the same units twice.'
/** The guard rule's answer for the test runner configuration of a test-suite campaign (R2-4). */
export const RUNNER_CONFIG_DENY = 'The test runner configuration decides what the carried tests run, so it stays as approved while the campaign runs. Do not change it and do not ask the person to stop the campaign for it. If it looks wrong, say so in your report (campaign_unit, action report) and go on with your own work.'
/**
 * The note of the run record that moves a campaign to the session that takes it over.
 * Machine-read from stored run records by its exact text: stored sessions depend on these words.
 * Add a new note, never reword this one (pinned in test/campaign-host/notes-frozen.test.ts).
 */
export const TAKEOVER_NOTE = 'Campaign continued in this session'
/** The answer when the session closed while its campaign was being loaded or started (fix 9). */
const CLOSED_TEXT = 'The session closed while the campaign was loaded; open it again to continue.'
/** The guard rule's answer for a write into the source or target files before the design approval (L5, B.1 "never edits a source file"). */
export function designPendingDeny(refactor = false): string {
  return `The campaign design is not approved yet, so nothing is written into the source or the target of the ${refactor ? 'refactor' : 'translation'}. The person approves the design in the AIDLC pane; do not ${unitWords(refactor).port} or build the code yourself. End your turn.`
}
export const DESIGN_PENDING_DENY = designPendingDeny()
/** The guard rule's answer for a build or package tool in a shell call before the design approval (R3-12: a shell call is no write, so it has its own words). */
export const DESIGN_PENDING_SHELL_DENY = 'The campaign design is not approved yet, so no build or package tool runs before the approval. The person approves the design in the AIDLC pane. Do not build, test or install anything yourself; end your turn.'
/** The guard rule's answer for a write into the target files by anyone but the engine's role agents while the engine owns the work (L6). */
export function engineOwnedDeny(refactor = false): string {
  const w = unitWords(refactor)
  return `The campaign engine ${w.verbs} the units ${refactor ? 'in' : 'into'} these files with its own agents, so they are not edited by hand while it runs. Do not ${w.verb} the units yourself and do not ask the person to stop or pause the campaign for it; end your turn.`
}
export const ENGINE_OWNED_DENY = engineOwnedDeny()
/** The guard rule's answer for a write into a planned source file after the approval (pass 5 R4-6). */
export const SOURCE_FROZEN_DENY = 'The source of this campaign stays as it was approved until the campaign is done: the units are captured and checked against it. Do not edit the source files and do not ask the person to stop the campaign for it. If a source file looks wrong, say so in your report and go on with your own work.'
/** Steered into a root turn still running when the campaign starts (L5: the turn of the request itself is no goal round, and nothing is planned yet for the guard to deny). */
export function campaignStartedText(refactor = false): string {
  const w = unitWords(refactor)
  return `A campaign was started for this request. The campaign engine indexes the source and drafts the design; after the person approves it the engine ${w.verbs} the units with its own agents. Do not ${w.port}, write or build any code yourself. Tell the person in one or two sentences that the campaign started, then end your turn.`
}
export const CAMPAIGN_STARTED_TEXT = campaignStartedText()
/** The notice to a root turn still running when the design is drafted (L5). */
export function designWaitText(refactor = false): string {
  const w = unitWords(refactor)
  return `The campaign design is drafted and waits for the person, who approves it in the AIDLC pane. Do not ${w.port}, write or build any code yourself: nothing is ${w.past} before the approval. End your turn now.`
}
export const DESIGN_WAIT_TEXT = designWaitText()
/** The notice to a root turn still running when the engine starts the units (L6). */
export function engineOwnsText(refactor = false): string {
  const w = unitWords(refactor)
  return `The campaign engine now ${w.verbs} the units with its own agents. Do not ${w.verb}, edit, build or test units yourself, and do not claim them. End your turn now; you get a round when a decision is needed.`
}
export const ENGINE_OWNS_TEXT = engineOwnsText()
/** The typed words that approve the open campaign design (a person's message only). */
const APPROVE_PHRASE = /^approve (?:the )?(?:campaign )?design[.!]?$/iu
/** The note of the run record a request for changes to the campaign design writes. */
export const DESIGN_CHANGES_NOTE = 'Campaign design sent back with changes'
/** The note of the run record written when the revised design waits for the person again. */
export const DESIGN_REVISED_NOTE = 'The campaign design was revised and waits for approval again'
/** After this many root turns with the design approved and module tasks still missing, the engine starts the units anyway (L5, L6: no stall for a plan the model did not finish). */
export const PLAN_TURNS_LIMIT = 2
/** The card when the units start although not every module has a task. */
export const PLAN_FALLBACK_TEXT = 'Not every module of the campaign has a task yet. The engine starts translating now; the plan column shows the modules, and their tasks can still be written.'
/** A view is read again from disk at most this often (R2-8). */
export const VIEW_REFRESH_MS = 5_000
/**
 * Records that could not be read are read again this often (R2-1): from a timer after a load (at most
 * CONSENT_RETRY_LIMIT times, then a card), and at most this often from a body change.
 */
const CONSENT_RETRY_MS = 30_000
export const CONSENT_RETRY_LIMIT = 10
/** The card when the session records could not be read after every retry (R2-1). */
export const RECORDS_UNREADABLE_TEXT = 'The records of this session could not be read, so the campaign design approval cannot be confirmed and no unit is translated. Reopen the session to try again, or stop the campaign.'

/** The card when the host has no key to mark its records with, so an approval could not be read back (R3-1). */
export const NO_KEY_TEXT = 'Cortex cannot read its review key, so the approval of the campaign design could not be recorded in a way that survives a restart. Nothing was approved. Check the key file under the Cortex home (aidlc/review.key), then approve again.'
/** The fixed lead of a run record note that repeats a stop message (R3-1: never the message alone). */
export const STOP_LEAD = 'Campaign stopped: '
/**
 * The note of the run record a person's stop writes (FINAL-DESIGN 9.8: the run goes on as an ordinary plan).
 * Machine-read from stored run records by its exact text: never reword it (notes-frozen.test.ts).
 * New records also carry `STOPPED_CODE`, which readers take first (H1-07).
 */
export const STOPPED_NOTE = 'Campaign stopped by the person'
/**
 * The machine-read `code` of the stop record (contract/records.ts). Only this note has a code: the
 * other campaign notes that are read back (approval, network, take-over, oracle, suite) count only
 * with the host's mark over their text (marks.ts), which a separate field would not be covered by.
 */
export const STOPPED_CODE = 'campaign-stopped'
/** What "stop campaign" answers when no ordinary run goes on after it (H1-01). */
export const STOPPED_IDLE_TEXT = 'Campaign stopped. Nothing was deleted. Say "start campaign" to resume, or send a request to go on with ordinary tasks.'
/** The guard rule's answer for a package or build tool run in a shell under an offline-only approval (H3-6). */
export const OFFLINE_SHELL_DENY = 'Compile and test the campaign target only with campaign_build and campaign_run; they keep the offline choice of the approved design.'

/** Build and package tools the guard looks for in shell text (H3-6); `PACKAGE_TOOLS` are the ones that can download. */
const BUILD_TOOLS: ReadonlySet<string> = new Set([
  'cargo', 'rustc', 'go', 'npm', 'pnpm', 'yarn', 'npx', 'tsc', 'pip', 'pip3', 'uv',
  'make', 'cmake', 'ninja', 'msbuild', 'g++', 'gcc', 'clang', 'clang++', 'cl', 'bun', 'deno', 'poetry', 'pipenv', 'rustup',
])
const PACKAGE_TOOLS: ReadonlySet<string> = new Set(['cargo', 'go', 'npm', 'pnpm', 'yarn', 'npx', 'pip', 'pip3', 'uv', 'bun', 'deno', 'poetry', 'pipenv', 'rustup'])
/** Words before a command that run it unchanged. */
const SHELL_WRAPPERS: ReadonlySet<string> = new Set(['sudo', 'time', 'env', 'exec', 'command', 'call', 'corepack', 'nohup', 'then', 'do', 'else', 'start', 'start-process', 'xargs', 'wsl'])
/** First arguments that only ask a tool about itself (never a build, never a download) when nothing follows them. */
const TOOL_QUERIES: ReadonlySet<string> = new Set(['--version', '-version', '-v', '-V', 'version', '--help', '-h', 'help'])
/** First arguments that ask for help whatever follows them (`cargo help build`). */
const HELP_WORDS: ReadonlySet<string> = new Set(['help', '--help', '-h'])
/** Shells that run the command that follows their flags (`cmd /c npm install`, `bash -lc cargo build`). */
const SHELLS: ReadonlySet<string> = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh'])
/** The word before a quoted text that makes the text a command line of its own (a shell's command flag, an evaluation word; a shell's own name counts too). */
const SHELL_COMMAND_FLAGS: ReadonlySet<string> = new Set(['-c', '-lc', '-command', '/c', '/k', 'eval', 'iex', 'invoke-expression'])
/** Shell flags that take a value (the value is skipped with the flag). */
const SHELL_VALUE_FLAGS: ReadonlySet<string> = new Set(['-executionpolicy', '-ep', '-ex', '-windowstyle', '-w', '-workingdirectory', '-wd', '-outputformat', '-inputformat', '-configurationname', '-o', '-version'])

/** A command word without its folder and its Windows extension, in lower case. */
const commandName = (word: string): string => (word.split(/[\\/]/u).pop() ?? '').toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/u, '')

/**
 * H3-6, N9: the build and package tools a shell text starts, as command words: at the start, after
 * `&&`, `||`, `;`, `|`, `&`, a line break, a bracket or a backtick, after variable assignments,
 * wrapper words and a shell with its flags (`cmd /c npm install`, `pwsh -Command npm install`,
 * `bash -lc cargo build`), with or without a folder and an extension, and `python -m pip`.
 * Quoted text is a command line only as the argument of a shell, of its command flag or of an
 * evaluation word (`bash -c "cargo build"`, `cmd /c "npm install"`, `powershell "npm install"`,
 * `iex "npm install"`); any other quoted text is an argument, so a search for a tool's
 * name (`grep -rn "cargo" .`) or a message (`git commit -m "go live"`) starts nothing. A quoted
 * word at a command position is the program itself (R3-12: `& "C:\Program Files\nodejs\npm.cmd"
 * install`) and counts by its name. An apostrophe inside a word (`don't`) opens no quote. A call that
 * only asks the tool about itself is not one: a query word with nothing after it (`cargo
 * --version`, `go version`), a help word (`cargo help build`) and `go env`. `cargo -v build` is a build.
 */
export function shellBuildTools(text: string): string[] {
  const found: string[] = []
  const source = text.slice(0, 20_000)
  const commands: string[] = []
  const outer = source.replace(/("|(?<![A-Za-z0-9])')((?:(?!\1)[^\n\r])*)\1/gu, (_all: string, _quote: string, body: string, offset: number) => {
    const lead = source.slice(Math.max(0, offset - 40), offset).trimEnd()
    const before = lead.split(/\s+/u).pop() ?? ''
    if (SHELL_COMMAND_FLAGS.has(before.toLowerCase()) || SHELLS.has(commandName(before))) {
      commands.push(body)
      return ' ; '
    }
    // A quote glued to a word is part of that word (`FOO="a b" cargo build`, `--out="x y"`).
    if (offset > 0 && /[^\s;|&(){}`]/u.test(source[offset - 1]!)) return '""'
    // R3-12 (a): the quote starts a command (the text start, after a separator, the call operator,
    // a wrapper word or an assignment): the quoted text is the program, so its name stands for it.
    const starts = lead === '' || /(?:&&|\|\||[;|&\n\r(){}`])$/u.test(lead) || SHELL_WRAPPERS.has(before.toLowerCase()) || /^[A-Za-z_][A-Za-z0-9_]*=\S*$/u.test(before)
    if (starts && body.trim() !== '') return ` ${commandName(body.trim()).replace(/\s+/gu, '_')} `
    return ' "" '
  })
  for (const segment of outer.split(/&&|\|\||[;|&\n\r(){}`]/u)) {
    const words = segment.trim().split(/\s+/u).filter(word => word !== '')
    let at = 0
    for (let moved = true; moved && at < words.length;) {
      moved = false
      while (at < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[at]!) || SHELL_WRAPPERS.has(words[at]!.toLowerCase()))) { at++; moved = true }
      if (at < words.length && SHELLS.has(commandName(words[at]!))) {
        at++
        moved = true
        // The shell's own flags (and the value of one that takes a value) come before its command.
        while (at < words.length && /^(?:-|\/[A-Za-z]$)/u.test(words[at]!)) at += SHELL_VALUE_FLAGS.has(words[at]!.toLowerCase()) ? 2 : 1
      }
    }
    if (at >= words.length) continue
    let tool = commandName(words[at]!)
    let rest = words.slice(at + 1)
    if (/^(?:python[0-9.]*|py)$/u.test(tool) && rest[0] === '-m' && /^pip[0-9.]*$/u.test(rest[1] ?? '')) { tool = 'pip'; rest = rest.slice(2) }
    if (!BUILD_TOOLS.has(tool)) continue
    const first = rest[0]
    if (first !== undefined && (HELP_WORDS.has(first) || (tool === 'go' && first === 'env') || (TOOL_QUERIES.has(first) && rest.length === 1))) continue
    found.push(tool === 'pip3' ? 'pip' : tool)
  }
  for (const command of commands) found.push(...shellBuildTools(command))
  return found
}
/** N3: why the loop starts the ordinary run when no adapter covers a detected pair. */
export const NO_ADAPTER_WHY = 'No campaign adapter covers this pair; planning the work as ordinary tasks'
/** Why the loop starts the ordinary run after a person's stop (the mockup's doStop). */
export const ORDINARY_WHY = 'The campaign was stopped; planning the port as ordinary tasks'
/** The same for an in-place refactor, which ports nothing (R3-3). */
export const ORDINARY_WHY_REFACTOR = 'The campaign was stopped; planning the refactor as ordinary tasks'
/**
 * The note of the driving record that ends a fork or second-driver pause of the loop in the campaign's writer (R4-3).
 * Machine-read from stored run records by its exact text: never reword it (notes-frozen.test.ts).
 */
export const DRIVES_NOTE = 'This session drives the campaign'

/** The loop's own pause notes for a fork or a second driver: no person paused the run (R4-3). */
export function loopViewPause(note: string | null | undefined): boolean {
  const text = bareNote(note)
  return text === FORK_NOTE || text === OTHER_DRIVER_NOTE
}

/** The note of the newest run record of a run in a session's events, or null. */
export function lastRunNote(events: readonly unknown[] | null, runId: string): string | null {
  let note: string | null = null
  for (const raw of events ?? []) {
    const event = raw as { type?: unknown; data?: { id?: unknown; note?: unknown } } | null
    if (event?.type !== 'plugin:aidlc/run' || event.data?.id !== runId) continue
    note = typeof event.data.note === 'string' ? event.data.note : null
  }
  return note
}

/**
 * The campaign this session stopped, from its events (R4-2): the newest campaign run record, when its
 * own state is cancelled. A general run written after the stop (the ordinary run) does not hide it.
 */
export function stoppedCampaignOf(events: readonly unknown[] | null): { id: string; byPerson: boolean; at: number | null } | null {
  let found: { id: string; byPerson: boolean; at: number | null } | null = null
  for (const raw of events ?? []) {
    const event = raw as { type?: unknown; time?: unknown; data?: { id?: unknown; state?: unknown; note?: unknown; code?: unknown } } | null
    const data = event?.type === 'plugin:aidlc/run' ? event.data : undefined
    const id = typeof data?.id === 'string' ? data.id : null
    if (event === null || data === undefined || !isCampaignRunId(id)) continue
    // H1-07: the code first; the note's words only for records written before the field existed.
    const byPerson = typeof data.code === 'string' ? data.code === STOPPED_CODE : bareNote(typeof data.note === 'string' ? data.note : null) === STOPPED_NOTE
    found = data.state === 'cancelled'
      ? { id, byPerson, at: typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : null }
      : null
  }
  return found
}

/** The list of open campaigns no live session drives is read again at most this often (R3-3). */
export const UNDRIVEN_SCAN_MS = 10_000

/** The guard rule's answer for a write into the target files or the folder of an open campaign that no live session drives (R3-3). */
export function undrivenDeny(id: string): string {
  return `Campaign ${id} is open in this workspace and no session drives it now, so its target files and its folder are not edited. Do not write there another way and do not delete or move anything of that campaign. Tell the person in one sentence that campaign ${id} must be continued or stopped by them, then go on with other work or end your turn.`
}

/** The card when a campaign still open on disk owns the target folder (R2-3). */
export function openElsewhereText(id: string, pair: { from: string; to: string }, target: string): string {
  return `Campaign ${id} (${pair.from} to ${pair.to}) is still open in this workspace and translates into ${target === '.' ? 'this folder' : `${target}/`}. Continue or stop it in the session that runs it; if that session is gone, delete .cortex/aidlc/campaigns/${id} to discard it. A second campaign into the same folder would translate the same units twice.`
}

/** The card when the campaign record on disk disagreed with the session's own records (R2-1). */
export function changedOutsideText(what: string, file: string, held = false): string {
  if (held) return `The approved checks in ${file} were changed outside Cortex (${what}); the campaign is held, and nothing is translated, built or checked until they are as approved again. Restore them and check again, or stop the campaign.`
  return `The campaign record ${file} was changed outside Cortex (${what}); it was put back to what this session approved. Nothing builds or downloads before you approve the design in the pane.`
}

/**
 * The approval and the pane traces of a campaign in a list of session events (R2-1): the run record
 * the host appends when the design is approved (with its terms and the oracle digest), the checks,
 * test baseline and narrowed-network records the engine appends after the approval, A11's pane
 * approval traces of a design task, and whether the newest run record of the campaign is A11's
 * finished one (and the kit waiver). `fallbackAt` dates an event that carries no time.
 *
 * R3-1: the approval, the oracle digest, the baseline and the network record count only with the
 * host mark for this campaign (`readMark`; `sign` is the host's signer, absent: none counts). Other
 * writers put text into run records of this id (the loop's blocker note is the model's own words),
 * so a note that merely reads like an approval is ignored. A marked note older than one already
 * accepted in this log is ignored too (an old record copied again); the host therefore never marks
 * a record earlier than one it marked or accepted before, whatever the system clock does
 * (`CampaignHost.seal`), and `markAt` hands the newest accepted time to the next load. A11's pane
 * traces carry no mark; they never approve anything alone (the host also asks the kit, which
 * checks its seal).
 */
export function consentOf(events: readonly unknown[], runId: string, fallbackAt: string, sign?: NoteSigner): Consent {
  let approved = false
  let approvedAt: string | null = null
  let terms: Consent['terms'] = null
  let oracle: string | null | undefined
  let previous: string | null | undefined
  let suite: Consent['suite']
  let last: string | undefined
  let waived = false
  let offline = false
  let newest = -1
  const pane: { task: number; at: string }[] = []
  for (const raw of events) {
    const event = raw as { type?: unknown; data?: unknown; time?: unknown } | null
    if (event === null || typeof event !== 'object' || event.type !== 'plugin:aidlc/run') continue
    const data = event.data as { id?: unknown; note?: unknown; state?: unknown; code?: unknown } | null
    if (data === null || typeof data !== 'object' || data.id !== runId) continue
    const note = typeof data.note === 'string' ? data.note : null
    if (typeof data.state === 'string') {
      last = data.state
      // Only a waiver among the finished records after the last other state counts.
      if (data.state !== 'finished') waived = false
      else if (isWaiver(data)) waived = true
    }
    if (note === null) continue
    const at = typeof event.time === 'number' && Number.isFinite(event.time) ? new Date(event.time).toISOString() : fallbackAt
    const task = /^Design for Task (\d+) /u.exec(note)?.[1]
    if (task !== undefined && note === approvalTraceNote(`Design for Task ${task}`, false)) { pane.push({ task: Number(task), at }); continue }
    const marked = readMark(sign, runId, note)
    if (marked === null || marked.at < newest) continue
    newest = marked.at
    const text = marked.text
    if (isApprovalNote(text)) {
      approved = true
      approvedAt = at
      const parsed = termsOfNote(text)
      terms = parsed ?? terms
      if (parsed?.oracle !== undefined) { previous = oracle; oracle = parsed.oracle }
      continue
    }
    const recorded = oracleOfNote(text)
    if (recorded !== undefined) { previous = oracle; oracle = recorded; continue }
    const baseline = suiteOfNote(text)
    if (baseline !== null) { suite = baseline; continue }
    if (text === NETWORK_NOTE) offline = true
    // Pass 1 R4-3: before the approval the person may open the registries again; after it never.
    else if (text === NETWORK_OPEN_NOTE && !approved) offline = false
  }
  return {
    approved, approvedAt, terms, paneApprovals: pane.slice(-20),
    ...oracle === undefined ? {} : { oracle },
    ...previous === undefined ? {} : { oraclePrevious: previous },
    ...suite === undefined ? {} : { suite },
    ...last === undefined ? {} : { finished: last === 'finished', waived: last === 'finished' && waived },
    ...offline ? { offline: true } : {},
    ...newest >= 0 ? { markAt: newest } : {},
  }
}

/** Did this session take the campaign over (its takeover record, marked by the host), per its events? */
export function tookOver(events: readonly unknown[] | null, runId: string, sign?: NoteSigner): boolean {
  return (events ?? []).some(raw => {
    const event = raw as { type?: unknown; data?: { id?: unknown; note?: unknown } } | null
    if (event?.type !== 'plugin:aidlc/run' || event.data?.id !== runId || typeof event.data.note !== 'string') return false
    return readMark(sign, runId, event.data.note)?.text === TAKEOVER_NOTE
  })
}

export interface CampaignHostDeps {
  host: AidlcHost
  goals: GoalsPort | null
  subagents: SubagentsPort | null
  runner: ConfinedRunner
  files: CampaignFiles
  now?: () => number
  ladder?: LadderOptions
  toolExists?: (agent: AgentLike, name: string) => boolean
  /** The workspace summary for the scorer (`summarizeWorkspace`); null switches scoring off. */
  summarize: ((root: string) => Promise<WorkspaceSummary>) | null
  /** The borderline call on the session's model; null: a borderline score is mentioned once instead. */
  ask?: ((agent: AgentLike, request: BorderlineRequest) => Promise<string | null>) | null
  /**
   * Builds a message for the root agent: a `notice` (a host-authored row that steers a turn still
   * running) or the `person`'s own words (the note of a request for changes). Absent: nothing is
   * sent; the reminder line and the tools still say the same.
   */
  message?: (kind: 'notice' | 'person', text: string, summary: string) => unknown | Promise<unknown>
  /** Timer for the coalesced rebuild (tests pass a manual one). */
  setTimer?: (fn: () => void, ms: number) => unknown
  /** Timer for the engine's backoffs (tests pass one that fires soon); returns a cancel. */
  engineTimer?: (fn: () => void, ms: number) => () => void
  /**
   * The stored events of a session by id (the session controller's inspection), or null when they
   * cannot be read. The design approval and the pane traces are read from them (R2-1); without
   * them a loaded campaign counts as not approved.
   */
  events?: (sessionId: string) => Promise<readonly unknown[] | null>
  /**
   * The host's signer for the marks on its own run records (marks.ts, R3-1; the entry derives it
   * from the installation's review key). Absent, or null answers: nothing can be marked or read, so
   * no approval survives a load and a new approval is refused with the reason.
   */
  sign?: NoteSigner
  /**
   * L7-aw1: after a person's stop the run goes on as an ordinary plan (FINAL-DESIGN 9.8, the
   * mockup's doStop): the loop starts its ordinary run on the session's goal. True when a run was
   * started or adopted. Absent, or false: the stopped campaign's goal is paused and nothing drives.
   */
  ordinary?: ((agent: AgentLike, why: string) => Promise<boolean>) | null
}

/** A campaign this session only shows. */
export interface CampaignView {
  run: CampaignRun
  why: ViewReason
  /** When it was read from disk. */
  loadedAt: number
  /** Nothing drives the campaign now: no live writer and no fresh lock (R2-8). */
  free: boolean
}

/** A goal service stand-in when the real one is missing: every move reports "no goal". */
const NO_GOALS: GoalsPort = {
  get: () => undefined,
  create: () => { throw new Error('The goal service is not available.') },
  edit: () => { throw new Error('The goal service is not available.') },
  pause: () => { throw new Error('The goal service is not available.') },
  resume: () => { throw new Error('The goal service is not available.') },
  block: () => { throw new Error('The goal service is not available.') },
}

const OPEN_RUN = new Set(['running', 'waiting_human', 'held', 'paused'])

export type ViewReason = 'fork' | 'other-session' | 'other-window'

const normTarget = (path: string): string => path.replace(/\\/gu, '/').replace(/^\.\/?/u, '').replace(/\/+$/u, '')

export class CampaignHost {
  readonly campaigns = new Map<string, CampaignRun>()
  /** Campaigns this session only shows (a fork, or another session or window drives them). */
  readonly views = new Map<string, CampaignView>()
  /**
   * Writer claims of loads and starts in flight (R2-4): `<workspace key> id:<campaign id>` and
   * `<workspace key> target:<target folder>` -> session id. Taken before the first await, given
   * back when the load or start settles (the campaigns map holds the writer from then on).
   */
  private readonly claims = new Map<string, string>()
  /** Campaign id -> the newest host mark time written or read back for it (`seal` never goes back). */
  private readonly markTimes = new Map<string, number>()
  /** When the records of a run whose consent was not known were last read (R2-1). */
  private readonly consentTried = new Map<string, number>()
  /** Timer reads of the records of a run whose consent was not known, per run (R2-1, at most CONSENT_RETRY_LIMIT). */
  private readonly consentTries = new Map<string, number>()
  /** The load of a session in flight and the agent it is for (fix 9: a newer agent waits for it, then loads afresh). */
  private readonly loads = new Map<string, { agent: AgentLike; job: Promise<void> }>()
  private readonly goalBySession = new Map<string, CampaignGoal>()
  private readonly mentioned = new Set<string>()
  /** The campaign detection a session was only told about (the mention card says "start campaign"), by session id (L5). */
  private readonly mentions = new Map<string, Detect>()
  /** Campaigns whose design the orchestrator revises after a request for changes (no approval is open meanwhile). */
  private readonly revising = new Set<string>()
  /** Campaign design decisions being recorded. */
  private readonly deciding = new Set<string>()
  /** Root turns that ended with the design approved and module tasks still missing, per campaign. */
  private readonly planTurns = new Map<string, number>()
  /** Runs whose units are being started (`beginUnits` awaits the install and the baseline): one start at a time. */
  private readonly beginning = new Set<string>()
  private readonly starting = new Set<string>()
  private readonly ownDetect = new Set<string>()
  private readonly ownRun = new Set<string>()
  private readonly summaries = new Map<string, { at: number; summary: Promise<WorkspaceSummary> }>()
  /** The time a kit design approval of the campaign's design task was first shown, per campaign (lw-L6-1 r2). */
  private readonly kitAskAt = new Map<string, { id: string; at: string }>()
  /** The campaign the person stopped, per session, with the stop time (L7-aw1: the stopped card). */
  private readonly personStops = new Map<string, { id: string; at: string; idle: boolean; refactor: boolean }>()
  /** Role agents the engine started in this process, by agent id (H1-03: a tag of one of them that is lost is a failure, never "moved"). */
  private readonly ownWorkers = new Set<string>()
  private readonly pending = new Map<string, unknown>()
  /** Runs whose design approval is being checked with the kit now. */
  private readonly approving = new Set<string>()
  /** The last (task, review, trace) the kit did not confirm, per run (a definite answer only). */
  private readonly kitRefused = new Map<string, string>()
  /** Retries after a kit failure per run, for one (task, review, trace). */
  private readonly kitRetries = new Map<string, { key: string; count: number }>()
  /** Runs whose "not done yet" card was shown for the current G-VAL findings. */
  private readonly notDoneShown = new Map<string, string>()
  /**
   * Open campaigns on disk that no live session of this host writes, per workspace key (R3-3): read
   * off the write path (at most every UNDRIVEN_SCAN_MS) and kept read-only for the guard rule.
   */
  private readonly undriven = new Map<string, { at: number; runs: CampaignRun[]; job: Promise<void> | null }>()
  readonly lock = new BuildLock()
  private readonly now: () => number
  /** Work in flight (detection passes, starts, loads): the suites await it. */
  private readonly jobs = new Set<Promise<unknown>>()
  /** Set by `dispose` (R2-02): this host drives nothing and writes nothing from then on. */
  private disposed = false
  /** The host's own timers still waiting (coalesced rebuild, consent and kit retries); cleared by `dispose`. */
  private readonly timers = new Set<unknown>()

  constructor(private readonly deps: CampaignHostDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Has `dispose` run (the registering child was disposed)? */
  get isDisposed(): boolean { return this.disposed }

  /** How many of the host's own timers still wait (the suites check it is zero after `dispose`). */
  get timersPending(): number { return this.timers.size }

  /** One timer of this host: never fires after `dispose`, and `dispose` cancels it. */
  private later(fn: () => void, ms: number): unknown {
    const set = this.deps.setTimer ?? ((run: () => void, wait: number) => { const t = setTimeout(run, wait); (t as { unref?: () => void }).unref?.(); return t })
    let handle: unknown = null
    let fired = false
    handle = set(() => {
      fired = true
      this.timers.delete(handle)
      if (!this.disposed) fn()
    }, ms)
    // A scheduler that fires at once (the suites) leaves nothing behind it.
    if (!fired) this.timers.add(handle)
    return handle
  }

  /**
   * R2-02: the child that registered this host was disposed (a goal, subagent or sandbox service it
   * uses was reloaded; the next child builds a new host). Every run is retired: its workers and
   * timers are cancelled, its queued writes dropped and its writer lock given back, so the new host
   * loads the same campaign as the one writer. Nothing is appended and no card is drawn after this.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const runs = new Set<CampaignRun>([...this.campaigns.values(), ...[...this.views.values()].map(view => view.run)])
    for (const run of runs) this.retireRun(run)
    for (const timer of this.timers) { try { clearTimeout(timer as Parameters<typeof clearTimeout>[0]) } catch { /* not a timer handle (a test scheduler) */ } }
    this.timers.clear()
    for (const map of [
      this.campaigns, this.views, this.pending, this.mentions, this.personStops, this.claims, this.markTimes, this.consentTried, this.consentTries,
      this.loads, this.goalBySession, this.planTurns, this.summaries, this.kitAskAt, this.kitRefused, this.kitRetries, this.notDoneShown, this.undriven,
    ]) map.clear()
    for (const set of [this.mentioned, this.revising, this.deciding, this.beginning, this.starting, this.ownDetect, this.ownRun, this.ownWorkers, this.approving]) set.clear()
  }

  /** Retirements still in flight (R3-01): each ends after the run's last queued write and the removal of its own lock. */
  private readonly retiring = new Set<Promise<void>>()

  private retireRun(run: CampaignRun): void {
    const job = run.retire().catch(error => { this.host.logger.warn(`campaign: ${String(error)}`) })
    this.retiring.add(job)
    void job.finally(() => this.retiring.delete(job))
    void this.track(job)
  }

  /**
   * R3-01: settles when every run this host retired has given its writer lock back. The
   * registration's disposer awaits it, so the next child's host loads a campaign only after the old
   * host's writes ended.
   */
  async retirement(): Promise<void> {
    while (this.retiring.size > 0) await Promise.allSettled([...this.retiring])
  }

  get host(): AidlcHost { return this.deps.host }

  private track<T>(job: Promise<T>): Promise<T> {
    this.jobs.add(job)
    void job.catch(error => this.host.logger.warn(`campaign: ${String(error)}`)).finally(() => this.jobs.delete(job))
    return job
  }

  /** Settles when every detection, start and load in flight has settled (the suites use it). */
  async idle(): Promise<void> {
    for (let i = 0; i < 20 && this.jobs.size > 0; i++) await Promise.allSettled([...this.jobs])
  }

  goalOf(sessionId: string): CampaignGoal {
    let goal = this.goalBySession.get(sessionId)
    if (goal === undefined) {
      goal = new CampaignGoal(this.deps.goals ?? NO_GOALS, () => this.host.settings().maxRounds, message => this.host.logger.warn(message))
      this.goalBySession.set(sessionId, goal)
    }
    return goal
  }

  private campaignDeps(session: SessionLike): CampaignDeps {
    return {
      host: this.host, goal: this.goalOf(session.id), subagents: this.deps.subagents, runner: this.deps.runner, lock: this.lock,
      files: this.deps.files, now: this.now, ...this.deps.ladder === undefined ? {} : { ladder: this.deps.ladder },
      ...this.deps.toolExists === undefined ? {} : { toolExists: this.deps.toolExists },
      ...this.deps.engineTimer === undefined ? {} : { timer: this.deps.engineTimer },
      changed: () => this.changed(session), logger: this.host.logger,
      appendRun: data => this.appendRun(session, data),
      workerStarted: agentId => { if (this.disposed) return; if (this.ownWorkers.size >= 5_000) this.ownWorkers.clear(); this.ownWorkers.add(agentId) },
      mark: (runId, note) => this.seal(runId, note),
      onLockLost: run => this.lockLost(session, run),
    }
  }

  /**
   * The note with the host mark for this campaign (R3-1), or null when the host has no key. The mark
   * time never goes back within a campaign: it is the clock, or one past the newest mark this host
   * wrote or read back for the campaign when the system clock was set back meanwhile (a manual
   * change, a resume from sleep, a time sync). A load ignores a marked record older than one before
   * it, so a mark dated by a clock that went back would make a real approval or digest not count.
   */
  seal(runId: string, note: string): string | null {
    const newest = this.markTimes.get(runId)
    const at = Math.max(Math.floor(this.now()), newest === undefined ? 0 : newest + 1)
    const marked = markNote(this.deps.sign, runId, note, at)
    if (marked !== null) this.markTimes.set(runId, at)
    return marked
  }

  /** A mark time read back from the records of a campaign: `seal` stays later than it. */
  private noteMarkTime(runId: string, at: number | undefined): void {
    if (at === undefined || !Number.isFinite(at)) return
    if (at > (this.markTimes.get(runId) ?? -1)) this.markTimes.set(runId, at)
  }

  /** Does this session only show a campaign another session or window drives (the loop refuses campaign work there, R3-3)? */
  isCampaignView(sessionId: string): boolean {
    return this.views.has(sessionId)
  }

  /**
   * Another live Cortex window took the writer lock of this session's campaign (S2-1): the run is
   * already read-only and detached; the session shows it as a view from now on, and its Now card
   * says that another window runs the campaign. "start campaign" takes it back once that window's
   * lock goes stale or is dropped (takeOver).
   */
  private lockLost(session: SessionLike, run: CampaignRun): void {
    if (this.disposed || this.campaigns.get(session.id) !== run) return
    this.campaigns.delete(session.id)
    this.views.set(session.id, { run, why: 'other-window', loadedAt: this.now(), free: false })
    this.kitRetries.delete(run.id)
    this.changed(session)
  }

  /**
   * Coalesced body rebuild of one session. The session is marked pending before the timer is set,
   * so a scheduler that fires at once (the suites) leaves nothing pending behind it.
   */
  private changed(session: SessionLike): void {
    if (this.disposed || this.pending.has(session.id)) return
    const fire = (): void => {
      this.pending.delete(session.id)
      this.countLedgerWriters()
      try { this.host.rebuild(session) } catch (error) { this.host.logger.warn(`campaign: rebuild failed: ${String(error)}`) }
    }
    this.pending.set(session.id, null)
    const timer = this.later(fire, REBUILD_COALESCE_MS)
    if (this.pending.has(session.id)) this.pending.set(session.id, timer)
  }

  /**
   * Campaign ledger writers: the open campaigns (not cancelled, not done) per workspace, the
   * maximum over workspaces. A workspace is keyed by hub.ts `workspaceKey`, the key the watcher and
   * kit-queue counters of the same state route use, so all three agree on what one workspace is.
   * Served as `counters.extra.ledgerWriters` on the state route for the D.2 live check (two
   * sessions on one workspace: at most one writer). Read-only views are not writers. Counted on
   * every coalesced rebuild, over the few runs of the host.
   */
  countLedgerWriters(): number {
    const byWorkspace = new Map<string, number>()
    let max = 0
    for (const run of this.campaigns.values()) {
      if (run.stage === 'cancelled' || run.stage === 'done' || run.readOnly) continue
      const key = workspaceKey(run.workspace)
      const n = (byWorkspace.get(key) ?? 0) + 1
      byWorkspace.set(key, n)
      if (n > max) max = n
    }
    this.host.counters.extra.ledgerWriters = max
    return max
  }

  /**
   * The live session of this host that writes an open campaign of the workspace with this id or
   * into this target folder, other than `sessionId`; null when none. A writer whose session is gone
   * is detached (it writes nothing more) and no longer counts.
   */
  writerFor(workspace: string, id: string | null, targetRoot: string | null, sessionId: string): string | null {
    const key = workspaceKey(workspace)
    // R2-4: a load or start in flight already holds its claim.
    for (const claimKey of [id === null ? null : this.claimKey(key, 'id', id), targetRoot === null ? null : this.claimKey(key, 'target', targetRoot)]) {
      if (claimKey === null) continue
      const holder = this.claims.get(claimKey)
      if (holder !== undefined && holder !== sessionId) return holder
    }
    for (const [sid, run] of [...this.campaigns]) {
      if (sid === sessionId || run.stage === 'cancelled' || run.stage === 'done' || run.readOnly) continue
      if (workspaceKey(run.workspace) !== key) continue
      // R3-4: the same campaign, or one whose target and sources collide with this target folder.
      if (run.id !== id && (targetRoot === null || !campaignsCollide({ targetRoot, roots: ['.'] }, run.record))) continue
      if (this.host.agentOf(sid) === undefined) {
        run.detach()
        this.campaigns.delete(sid)
        continue
      }
      return sid
    }
    return null
  }

  private claimKey(workspaceKeyed: string, kind: 'id' | 'target', value: string): string {
    return `${workspaceKeyed}\u0000${kind}:${kind === 'target' ? normTarget(value).toLowerCase() : value}`
  }

  /**
   * Take a writer claim synchronously (R2-4): false when another session holds it, or another live
   * session already writes that campaign or folder. The caller gives it back (`unclaim`).
   */
  private claim(workspace: string, kind: 'id' | 'target', value: string, sessionId: string): boolean {
    const key = this.claimKey(workspaceKey(workspace), kind, value)
    const holder = this.claims.get(key)
    if (holder !== undefined && holder !== sessionId) return false
    if (kind === 'target') {
      // R3-4: a target claim of another session that holds this folder, or lies in it, collides too.
      const prefix = `${workspaceKey(workspace)}\u0000target:`
      for (const [held, session] of this.claims) {
        if (session === sessionId || !held.startsWith(prefix)) continue
        const other = held.slice(prefix.length)
        if (pathHolds(other, value) || pathHolds(value, other)) return false
      }
    }
    if (this.writerFor(workspace, kind === 'id' ? value : null, kind === 'target' ? value : null, sessionId) !== null) return false
    this.claims.set(key, sessionId)
    return true
  }

  private unclaim(workspace: string, kind: 'id' | 'target', value: string, sessionId: string): void {
    const key = this.claimKey(workspaceKey(workspace), kind, value)
    if (this.claims.get(key) === sessionId) this.claims.delete(key)
  }

  /** A session's stored events, or null (R2-1). */
  private async readEvents(sessionId: string): Promise<readonly unknown[] | null> {
    const read = this.deps.events
    if (read === undefined) return null
    try { return await read(sessionId) } catch { return null }
  }

  /**
   * The consent of a campaign from the records of this session and of every session that wrote the
   * campaign before (an approval made in the session a fork came from counts). Each approval or
   * trace must name this campaign id, which only the host writes. Null when this session's own
   * events cannot be read. The sessions are read oldest first (the writer list of the record; this
   * session at its place there, or first when it is not a writer: a fork holds a copy of an older
   * log), and the newest oracle digest, suite baseline and finished state win.
   */
  private async consentFor(run: CampaignRun, own: readonly unknown[] | null): Promise<Consent | null> {
    if (own === null) return null
    const at = new Date(this.now()).toISOString()
    const writers = run.hostFields.sessions.filter(id => id !== run.session.id).slice(-5)
    const order = run.hostFields.sessions.includes(run.session.id)
      ? run.hostFields.sessions.filter(id => id === run.session.id || writers.includes(id))
      : [run.session.id, ...writers]
    const consents: Consent[] = []
    for (const id of order) {
      const events = id === run.session.id ? own : await this.readEvents(id)
      if (events === null) continue
      const consent = consentOf(events, run.id, at, this.deps.sign)
      consents.push(consent)
      // The next mark of this campaign is later than every mark the records hold (a clock set back).
      this.noteMarkTime(run.id, consent.markAt)
    }
    const approvals = consents.filter(c => c.approved).sort((a, b) => Date.parse(a.approvedAt ?? '') - Date.parse(b.approvedAt ?? ''))
    const newest = approvals.at(-1)
    const latest = [...consents].reverse()
    const oracleAt = latest.findIndex(c => c.oracle !== undefined)
    const oracle = oracleAt < 0 ? undefined : latest[oracleAt]
    // The digest recorded before the newest one: in the same log, else the next older log naming one.
    const previous = oracle === undefined ? undefined
      : oracle.oraclePrevious !== undefined ? oracle.oraclePrevious : latest.slice(oracleAt + 1).find(c => c.oracle !== undefined)?.oracle
    const suite = latest.find(c => c.suite !== undefined)?.suite
    const ended = latest.find(c => c.finished !== undefined)
    return {
      approved: newest !== undefined, approvedAt: newest?.approvedAt ?? null,
      terms: [...approvals].reverse().find(c => c.terms !== null)?.terms ?? null,
      paneApprovals: consents.flatMap(c => c.paneApprovals).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-20),
      ...oracle === undefined ? {} : { oracle: oracle.oracle ?? null },
      ...previous === undefined ? {} : { oraclePrevious: previous },
      ...suite === undefined ? {} : { suite },
      ...ended === undefined ? {} : { finished: ended.finished === true, waived: ended.waived === true },
      // R3-4: a narrowing to offline only recorded in any of the logs stands (it can never widen again).
      ...consents.some(c => c.offline === true) ? { offline: true } : {},
    }
  }

  /** The cards of a consent applied at a load (R2-1): what was put back, and what holds the campaign. */
  private consentCards(session: SessionLike, run: CampaignRun, change: ConsentChange): void {
    if (change.corrected !== null) this.host.card(session, changedOutsideText(change.corrected, `${run.relDir}/campaign.json`))
    if (change.held !== null) this.host.card(session, changedOutsideText(change.held, `${run.relDir}/`, true))
  }

  /** Did this session make the campaign id (it is the original), or take the campaign over (R2-9)? */
  private owns(session: SessionLike, run: CampaignRun, events: readonly unknown[] | null): boolean {
    const detection = run.record.detection
    if (detection !== null && campaignIdFor(session.id, detection.at, run.record.adapter) === run.id) return true
    return tookOver(events, run.id, this.deps.sign)
  }

  /**
   * End this session's live campaign-role tags whose agent is not a live descendant of the session
   * (a fork's inherited tags, a restarted session's lost workers) and is not a worker of `keep` (R2-2).
   * The outcome follows the team's own rule (agents/team.ts `reconcile`; H1-03, H3-12):
   *   - `moved`: the agent is alive below another root, or this session is a fork (a seeded session
   *     that is no child) and the tag came with the original's records. That agent works on in the
   *     original; here it is no failure and no attempt.
   *   - `failed`: the session's own worker that is gone (a role agent does not survive a restart),
   *     a fork's worker the engine started in this process included.
   */
  private endPhantomTags(session: SessionLike, keep: CampaignRun | null): void {
    const fork = session.header.isSeeded === true && !this.host.isChild(session)
    for (const tag of this.host.liveOf(session).team?.live ?? []) {
      if (!isCampaignRole(tag.role) || keep?.workers.has(tag.agentId) === true) continue
      const agent = this.host.agentOf(tag.agentId)
      if (agent !== undefined && descendsFrom(this.host, agent.session, session.id)) continue
      const outcome = agent !== undefined || (fork && !this.ownWorkers.has(tag.agentId)) ? 'moved' : 'failed'
      this.ownWorkers.delete(tag.agentId)
      this.host.append(session, 'plugin:aidlc/agent', { op: 'end', agentId: tag.agentId, outcome })
    }
  }

  // ---- registration (E.5) -------------------------------------------------------------------------

  register(registries: Registries): () => void {
    const off: (() => void)[] = []
    this.countLedgerWriters()
    off.push(registries.registerRoute('POST', apiPath(ACTION_ROUTE_NAMES.stopCampaign), request => this.stopRoute(request)))
    off.push(registries.registerRoute('GET', apiPath(READ_ROUTE_NAMES.unit), request => this.unitRoute(request)))
    // P3R4-2, N14, N15: the loop asks before it finishes a campaign run, so a closed run is never left
    // finished while the campaign is not done, and the person is offered the waiver when only G-VAL stands.
    off.push(registerCampaignDoneCheck(this.host, (session, runId) => this.doneVerdict(session, runId)))
    for (const tool of campaignTools({
      campaignFor: agent => this.campaignFor(agent), workerOf: agent => this.workerOf(agent), isRoot: agent => this.isRoot(agent),
      revising: run => this.revising.has(run.id),
      runner: this.deps.runner, lock: this.lock, now: this.now,
    })) off.push(registries.registerTool(tool))
    off.push(registries.registerVerb({ verb: 'campaign on', hint: 'campaign on', handler: ({ agent }) => this.startByPerson(agent) }))
    off.push(registries.registerVerb({ verb: 'campaign off', hint: 'campaign off', handler: ({ agent }) => this.stop(agent) }))
    off.push(registries.registerVerb({ verb: 'campaign offline', hint: 'campaign offline', handler: ({ agent }) => this.setNetwork(agent, 'offline-only') }))
    off.push(registries.registerVerb({ verb: 'campaign online', hint: 'campaign online', handler: ({ agent }) => this.setNetwork(agent, 'allow-listed') }))
    off.push(registries.registerWriteScope(campaignWriteScope(call => this.scopeOf(call))))
    off.push(registries.registerGuardRule(call => this.guard(call)))
    // The pane's approve and request-changes routes (A11) hand the campaign's design approval to this host.
    off.push(registerCampaignApprovals(this.host, (agent, approvalId, decision) => this.designDecision(agent, approvalId, decision)))
    // R3-3: the loop asks whether a session only shows a campaign (it refuses campaign work there).
    off.push(registerCampaignViews(this.host, sessionId => this.isCampaignView(sessionId)))
    // H3-13, H4-7: the loop adds the digest of the terms to the fingerprint of the campaign design approval.
    off.push(registerCampaignTerms(this.host, (session, approvalId) => this.termsDigestOf(session, approvalId)))
    off.push(registries.registerNowProvider(input => this.contribution(input.session, input.live, input.body)))
    off.push(registries.registerStateReminder({ id: 'campaign', order: 60, text: session => this.reminder(session) }))
    off.push(registries.onAgentCreated((agent, info) => { void this.track(this.agentCreated(agent, info)) }))
    off.push(registries.onTurnEnd((session, agent) => this.turnEnded(session, agent)))
    off.push(registries.onBodyChanged((session, change) => { void this.track(this.bodyChanged(session, change.body)) }))
    // Read-only views are read again from disk every few seconds while there are any (R2-8).
    const refresh = setInterval(() => { if (this.views.size > 0) void this.track(this.refreshViews()) }, VIEW_REFRESH_MS * 2)
    ;(refresh as { unref?: () => void }).unref?.()
    off.push(() => clearInterval(refresh))
    // Host shutdown or a reload of the registering child (R2-02): every run is retired (workers and
    // timers cancelled, writer locks given back), so the next host or another window takes over at once.
    off.push(() => this.dispose())
    return () => { for (const dispose of off.reverse()) { try { dispose() } catch { /* already gone */ } } }
  }

  // ---- lookups -------------------------------------------------------------------------------------

  private rootSessionOf(agent: AgentLike): SessionLike | undefined {
    return this.host.governing(agent.session) ?? (this.host.isChild(agent.session) ? undefined : agent.session)
  }

  campaignFor(agent: AgentLike): CampaignRun | null {
    const worker = this.workerOf(agent)
    if (worker !== null) return this.runOfWorker(agent.id)
    const root = this.rootSessionOf(agent)
    const run = root === undefined ? undefined : this.campaigns.get(root.id)
    return run === undefined || run.stage === 'cancelled' || run.readOnly ? null : run
  }

  private runOfWorker(agentId: string): CampaignRun | null {
    for (const run of this.campaigns.values()) if (run.workers.has(agentId)) return run
    return null
  }

  workerOf(agent: AgentLike): RoleWorker | null {
    for (const run of this.campaigns.values()) {
      const worker = run.workers.get(agent.id)
      if (worker !== undefined) return worker
    }
    return null
  }

  isRoot(agent: AgentLike): boolean {
    return !this.host.isChild(agent.session) && this.campaigns.has(agent.session.id)
  }

  /** The scope context of a write by a campaign role agent the engine started. */
  private scopeOf(call: WriteCall): { role: CampaignRole; context: ReturnType<CampaignRun['scopeContext']> } | null {
    const worker = this.workerOf(call.agent)
    if (worker === null) return null
    const run = this.runOfWorker(call.agent.id)
    if (run === null) return null
    return { role: worker.role, context: run.scopeContext(run.unit(worker.unit)) }
  }

  /**
   * The guard rule over every agent's file writes while a campaign of the workspace is open (S2-2):
   * the campaign folder is the engine's (the test author writes its own golden and harness folders,
   * and the orchestrator may edit the design draft before the approval; the role scopes decide the
   * rest), and the carried tests stay as approved. Shell writes are not seen here; the hashes of
   * the golden folders and the carried tests catch those (S2-1).
   *
   * H3-6: a shell call of an agent that is no role worker is read for build and package tools
   * (`shellBuildTools`): before the design approval none of them starts (owner decision 7: nothing
   * builds or downloads before the approval), and under an approval with "offline only" the ones
   * that can download are refused, with the campaign tools named instead.
   */
  guard(call: GuardCall): GuardVerdict {
    const key = workspaceKey(call.root)
    if (typeof call.text === 'string' && call.text !== '') {
      const tools = shellBuildTools(call.text)
      if (tools.length > 0) {
        for (const run of this.campaigns.values()) {
          if (run.stage === 'cancelled' || run.stage === 'done' || run.readOnly || workspaceKey(run.workspace) !== key || run.workers.has(call.agent.id)) continue
          if (run.stage === 'inventory' || (run.stage === 'design' && !run.approved)) return { deny: DESIGN_PENDING_SHELL_DENY }
          if (run.approved && run.record.design.network === 'offline-only' && tools.some(tool => PACKAGE_TOOLS.has(tool))) return { deny: OFFLINE_SHELL_DENY }
        }
      }
    }
    if (call.writes.length === 0) return undefined
    const driven = new Set<string>()
    for (const run of this.campaigns.values()) {
      if (run.stage === 'cancelled' || run.stage === 'done' || run.readOnly || workspaceKey(run.workspace) !== key) continue
      driven.add(run.id)
      const worker = run.workers.get(call.agent.id)
      const tests = run.testFiles()
      for (const path of call.writes) {
        const rel = insideWorkspace(run.workspace, path)
        if (rel === null) continue
        if (globMatch(`${run.relDir}/**`, rel)) {
          if (worker?.role === 'campaign-test-author' && (globMatch(`${run.relDir}/golden/**`, rel) || globMatch(`${run.relDir}/harness/**`, rel))) continue
          if (worker === undefined && !run.approved && (globMatch(`${run.relDir}/design.md`, rel) || globMatch(`${run.relDir}/plan/**`, rel))) continue
          return { deny: CAMPAIGN_FOLDER_DENY }
        }
        if (tests.some(test => globMatch(test, rel))) return { deny: CARRIED_TESTS_DENY }
        // R3-4 of pass 5: fixtures, snapshots, expected outputs and mocks under a test folder are the oracle too.
        if (run.inTestTree(rel)) return { deny: CARRIED_TESTS_DENY }
        if (run.isRunnerConfig(rel)) return { deny: RUNNER_CONFIG_DENY }
        if (worker !== undefined) continue
        // L5, L6: only the engine's role agents write the code of the campaign. Before the approval
        // nothing is written into its source or target; from the approval on the target is the
        // engine's until integration (the person pauses or stops the campaign to edit by hand).
        const code = run.codeFile(rel)
        if (code === null) continue
        if (run.stage === 'inventory' || (run.stage === 'design' && !run.approved)) return { deny: designPendingDeny(run.isRefactor) }
        if (code === 'target' && (run.stage === 'design' || (run.stage === 'running' && !run.isPaused))) return { deny: engineOwnedDeny(run.isRefactor) }
        // Pass 5 R4-6 (B.4: nobody touches the source tree): from the approval to done or a stop.
        if (code === 'source' && run.sourceFrozen(rel)) return { deny: SOURCE_FROZEN_DENY }
      }
    }
    // R3-3: an open campaign that no live session of this host writes (its writer is gone, or it
    // runs in another window) still owns its target files and its folder: this session's views and
    // the open campaigns read from disk say which. Nobody here is its role agent.
    // R4-5: the list is read again (throttled) before it can deny, so an entry of a campaign that was
    // stopped or finished elsewhere stops denying at the next scan.
    this.scanUndriven(this.rootSessionOf(call.agent) ?? call.agent.session, call.root)
    const seen = new Set<string>()
    for (const run of [...[...this.views.values()].map(view => view.run), ...this.undriven.get(key)?.runs ?? []]) {
      if (driven.has(run.id) || seen.has(run.id) || run.stage === 'cancelled' || run.stage === 'done' || workspaceKey(run.workspace) !== key) continue
      seen.add(run.id)
      for (const path of call.writes) {
        const rel = insideWorkspace(run.workspace, path)
        if (rel === null) continue
        if (globMatch(`${run.relDir}/**`, rel) || run.codeFile(rel) === 'target') return { deny: undrivenDeny(run.id) }
      }
    }
    return undefined
  }

  /**
   * Read the open campaigns of a workspace that no live session of this host writes (R3-3), off the
   * write path and at most every UNDRIVEN_SCAN_MS: each is loaded read-only once (plan and target
   * files) and then only read again where it changed. The guard rule denies writes into their
   * target files and folders. A campaign that is stopped, done or driven here is not kept.
   */
  scanUndriven(session: SessionLike, workspace: string): void {
    const key = workspaceKey(workspace)
    let entry = this.undriven.get(key)
    if (entry === undefined) { entry = { at: Number.NEGATIVE_INFINITY, runs: [], job: null }; this.undriven.set(key, entry) }
    if (entry.job !== null || this.now() - entry.at < UNDRIVEN_SCAN_MS) return
    const state = entry
    state.job = this.track((async () => {
      try {
        let names: string[]
        try { names = await this.deps.files.fs.readdir(join(workspace, '.cortex', 'aidlc', 'campaigns')) } catch { names = [] }
        const runs: CampaignRun[] = []
        for (const name of names.slice(0, 200)) {
          if ([...this.campaigns.values()].some(run => run.id === name && !run.readOnly && workspaceKey(run.workspace) === key)) continue
          let run = state.runs.find(known => known.id === name)
          if (run !== undefined && await run.refreshFromDisk().catch(() => 'reload' as const) === 'reload') run = undefined
          if (run === undefined) {
            const loaded = await CampaignRun.load(session, workspace, name, this.campaignDeps(session), { recover: false, open: false }).catch(() => null)
            if (loaded === null) continue
            loaded.readOnly = true
            run = loaded
          }
          if (run.stage !== 'cancelled' && run.stage !== 'done') runs.push(run)
        }
        state.runs = runs
      } finally {
        state.at = this.now()
        state.job = null
      }
    })())
  }

  // ---- body, Now card, reminder ----------------------------------------------------------------------

  contribution(session: SessionLike, live: AidlcLive, body: AidlcBody | null): BodyContribution | null {
    const view = this.views.get(session.id)
    const run = this.campaigns.get(session.id) ?? view?.run
    // L7-aw1: a campaign the person stopped shows the stopped card (the run goes on as an ordinary
    // plan) until a later run record of the session, the ordinary run, supersedes it.
    const stopped = view === undefined ? this.personStops.get(session.id) : undefined
    if (stopped !== undefined && (run === undefined || run.stage === 'cancelled')) {
      // H1-01: "Running the port as an ordinary task" only while that run starts; when none goes on, a paused card that says so.
      if (live.run !== null && live.run.id === stopped.id && live.run.state === 'cancelled') return { campaign: null, now: stopped.idle ? stoppedIdleNow(stopped.id, stopped.at) : stoppedNow(stopped.at, stopped.refactor) }
      if (live.run !== null && live.run.id !== stopped.id) this.personStops.delete(session.id)
    }
    if (run === undefined) return null
    if (run.stage === 'cancelled') return { campaign: null }
    const block = run.campaignBlock()
    const counts = run.counts()
    const host = run.hostFields
    // Only the campaign's own design task stands for the campaign design (its approval, its references).
    const designTask = run.stage === 'design' && !run.approved ? this.designTaskOf(run, body) : null
    // A kit design approval of the campaign's design task (a kit task the orchestrator wrote for it)
    // stands for the campaign design; otherwise the campaign's own approval does (L5).
    const kitApproval = view === undefined ? openDesignApproval(body, designTask?.id ?? null) : null
    const own = view === undefined && kitApproval === null && this.designApprovalOpen(run) ? campaignApproval(run.id) : null
    const now = campaignNow({
      id: run.id, stage: run.stage, pair: run.record.pair, approved: run.approved, designFile: run.record.design.file,
      unsafeBudget: run.record.unsafeBudget, policy: run.record.policy, stop: host.stop,
      missingTools: run.record.toolchain?.missing.filter(m => m.role === 'target').map(m => m.name) ?? [],
      counts, block, approval: kitApproval ?? own, refs: designRefs(designTask, run.record.design.file),
      harness: run.adapter.harness === 'test-suite' ? 'test-suite' : 'golden',
      // R3-3: an in-place refactor translates nothing; its cards say "refactor".
      refactor: run.isRefactor,
      // A view drives nothing: a planner tag it shows is never its own (R2-2).
      plannerLive: view === undefined && (live.team?.live ?? []).some(tag => tag.role === 'planner' || tag.role === 'campaign-planner'),
      decision: this.goalOf(session.id).currentDecision,
      runFinished: live.run?.id === run.id && live.run.state === 'finished', paused: run.isPaused,
      // The campaign's own design approval keeps the time the ask was opened (the draft, or its last
      // revision), so a rebuild of the body never moves the time on the card (L6). A kit design
      // approval of the campaign's design task is shown by this card too (in front of the loop's), so
      // it keeps the time it was first shown here; a new ask (closed, then opened again) gets a new one.
      at: own !== null && host.designDraftedAt !== null ? host.designDraftedAt : kitApproval !== null ? this.kitAskTime(run.id, kitApproval.id) : new Date(this.now()).toISOString(),
      gval: host.gval, viewOnly: view?.why ?? null, viewFree: view?.free === true, slotStarved: view === undefined && run.slotStarved(),
      stalled: view === undefined ? run.stallReason() : null,
      doneProblem: view === undefined ? run.doneProblem : null,
      skeletons: run.plan === null ? true : run.plan.units.some(unit => unit.kind === 'skeleton'),
      // N15: the loop's waiver approval of this run (only G-VAL stands in the way), offered on the G-VAL card.
      waiver: view === undefined ? (body?.approvals ?? []).find(a => isWaiverApproval(a) && a.run === run.id)?.id ?? null : null,
      // N18: the Integration and Audit gates as the profile has them, for the done card's sentence.
      review: doneReviewOf(body),
      network: run.record.design.network,
      // H3-7, H5-3, H6-6: the cards word parked units by the pair's own bridge label, never "FFI" for every pair.
      bridge: run.adapter.bridge,
      // H5-4, H6-5: done through the person's acceptance of weaker evidence is never drawn as "verified".
      waived: run.waived,
    })
    if (kitApproval === null) this.kitAskAt.delete(run.id)
    return { campaign: block, taskModules: this.taskModules(run, body), ...own === null ? {} : { approvals: [own] }, ...now === null ? {} : { now } }
  }

  /** The time a kit design approval was first shown for this campaign (kept while the same approval stays open). */
  private kitAskTime(runId: string, approvalId: string): string {
    const held = this.kitAskAt.get(runId)
    if (held !== undefined && held.id === approvalId) return held.at
    const at = new Date(this.now()).toISOString()
    this.kitAskAt.set(runId, { id: approvalId, at })
    return at
  }

  /** The campaign's answer to the loop at the finish of its run (`registerCampaignDoneCheck`). */
  async doneVerdict(session: SessionLike, runId: string): Promise<CampaignDoneVerdict> {
    const run = this.campaigns.get(session.id)
    // Not this host's campaign to judge (a view, another run, a stopped one): the loop decides.
    if (run === undefined || run.id !== runId || run.readOnly || run.stage === 'cancelled') return { done: true }
    const verdict = await run.checkDone()
    if (!verdict.done) this.changed(session)
    return verdict
  }

  /** The campaign's own design approval is open: the design is drafted, not approved, and not being revised. */
  private designApprovalOpen(run: CampaignRun): boolean {
    return run.designOpen && !run.readOnly && !this.revising.has(run.id)
  }

  /** The campaign's own design task in the body (by its design references, else its title), or null. */
  designTaskOf(run: CampaignRun, body: AidlcBody | null): Task | null {
    return campaignDesignTask(body, run.record.design.file, designTaskTitle(run.record.pair))
  }

  /** Body task id -> module id, by the module task titles the plan gives (`moduleTasks`). */
  taskModules(run: CampaignRun, body: AidlcBody | null): Map<number, string> {
    const out = new Map<number, string>()
    const plan = run.plan
    const tasks = body?.tasks
    if (plan === null || tasks === null || tasks === undefined) return out
    const wanted = moduleTasks(plan, run.record.pair).map(t => ({ module: t.module, title: t.title.toLowerCase(), name: plan.modules.find(m => m.id === t.module)?.name.toLowerCase() ?? t.module.toLowerCase() }))
    for (const task of tasks) {
      const title = task.title.toLowerCase()
      const hit = wanted.find(w => title === w.title || title.includes(w.title)) ?? wanted.find(w => new RegExp(`(^|[^a-z0-9_])${escapeRe(w.name)}([^a-z0-9_]|$)`, 'u').test(title) && /\b(translate|port|module|refactor)\b/u.test(title))
      if (hit !== undefined && ![...out.values()].includes(hit.module)) out.set(task.id, hit.module)
    }
    return out
  }

  reminder(session: SessionLike): string | null {
    const run = this.campaigns.get(session.id)
    if (run === undefined) return null
    return reminderLine({ stage: run.stage, pair: run.record.pair, counts: run.counts(), decision: this.goalOf(session.id).currentDecision, stop: run.hostFields.stop, approved: run.approved, designFile: run.record.design.file, revising: this.revising.has(run.id), doneProblem: run.doneProblem, refactor: run.isRefactor })
  }

  // ---- hooks -----------------------------------------------------------------------------------------

  /** A committed event of a live session (the entry subscribes `session/event`). */
  onEvent(session: SessionLike, event: EventLike): void {
    if (this.disposed || this.host.isChild(session)) return
    const agent = this.host.agentOf(session.id)
    if (agent === undefined) return
    const data = (event.data ?? {}) as Record<string, unknown>
    if (event.type === 'user/message') {
      const source = (data.source ?? null) as { kind?: unknown } | null
      if (source !== null && source.kind === 'goal') {
        const run = this.campaigns.get(session.id)
        if (run !== undefined) {
          this.goalOf(session.id).roundAdmitted(agent, this.engineMessage(session.id))
          // The round is admitted: the engine claims again (it held new claims while the round waited).
          run.pump()
        }
        return
      }
      // Only a message whose source says it is the person's can approve the design by its words.
      if (source === null || source.kind === undefined || source.kind === 'user') void this.track(this.onUserText(agent, textOf(data.content), source !== null && source.kind === 'user'))
      return
    }
    if (event.ignorable !== true) return
    if (event.type === 'plugin:aidlc/agent') {
      // P3R2-5: one of the root's own agents ended, so a slot may be free for a waiting unit.
      const end = data as { op?: unknown; agentId?: unknown }
      const run = this.campaigns.get(session.id)
      if (end.op === 'end' && run !== undefined && typeof end.agentId === 'string' && !run.workers.has(end.agentId)) run.pump()
      return
    }
    if (event.type === 'plugin:aidlc/run' && !this.ownRun.has(session.id)) {
      const record = data as unknown as AidlcRecords['plugin:aidlc/run']
      // An approval trace (A11's third trace of a pane approval) only records who approved what.
      if (isApprovalTrace(record.note)) void this.track(this.onApprovalTrace(session, record))
      else void this.track(this.onRunRecord(agent, record))
    } else if (event.type === 'plugin:aidlc/detect' && !this.ownDetect.has(session.id)) {
      const detect = data as unknown as Detect
      if (detect.kind !== 'general' && !detect.stopped && !this.activeCampaign(session.id)) void this.track(this.startFromDetect(agent, detect, true))
    }
  }

  private engineMessage(sessionId: string): string {
    const run = this.campaigns.get(sessionId)
    if (run === undefined || run.stage === 'inventory') return 'The campaign engine is indexing'
    return `${run.inFlight.toLocaleString('en-US')} ${run.inFlight === 1 ? 'unit' : 'units'} in flight`
  }

  private activeCampaign(sessionId: string): boolean {
    const run = this.campaigns.get(sessionId)
    return this.starting.has(sessionId) || this.views.has(sessionId) || (run !== undefined && run.stage !== 'cancelled' && run.stage !== 'done')
  }

  turnEnded(session: SessionLike, agent: AgentLike | undefined): void {
    if (this.disposed || agent === undefined || this.host.isChild(session) || !this.campaigns.has(session.id)) return
    this.goalOf(session.id).turnEnded(agent)
    const run = this.campaigns.get(session.id)
    if (run === undefined || run.readOnly) return
    // The orchestrator revised the design after a request for changes: it goes back to the person.
    if (this.revising.has(run.id)) { void this.track(this.designRevised(agent, run)); return }
    // The plan turn ended: the units start once every module has its task, or after PLAN_TURNS_LIMIT turns without them.
    if (run.stage === 'design' && run.approved && run.plan !== null && run.hostFields.stop === null) void this.track(this.planTurnEnded(agent, run))
  }

  /** Is a turn of this agent running now (as the loop reads it: no status means idle)? */
  private busy(agent: AgentLike): boolean {
    const status = (agent as { status?: unknown }).status
    return status !== undefined && status !== 'idle'
  }

  /**
   * Send the root agent a host-authored notice (steered into a turn still running) or the person's
   * own words (a follow-up message that starts its turn). Nothing is sent without the message port.
   */
  private async tell(agent: AgentLike, kind: 'notice' | 'person', text: string, summary = ''): Promise<void> {
    const build = this.deps.message
    if (build === undefined) return
    try {
      const message = await build(kind, text, summary)
      if (message === null || message === undefined) return
      const follow = (agent as { followup?: (message: unknown) => void }).followup
      if (kind === 'person' && typeof follow === 'function') follow.call(agent, message)
      else agent.steer(message)
    } catch (error) {
      this.host.logger.warn(`campaign: a message to the orchestrator failed: ${String(error)}`)
    }
  }

  /**
   * The design is drafted (or revised) and waits for the person (L5): the body carries the
   * campaign's approval first, then the goal is blocked with the human gate (a gate with no
   * approval in the body would be lifted by the loop), and a root turn still running is told to end.
   */
  private openDesign(agent: AgentLike, run: CampaignRun, notify = true): void {
    const session = agent.session
    if (!this.designApprovalOpen(run)) return
    try { this.host.rebuild(session) } catch (error) { this.host.logger.warn(`campaign: rebuild failed: ${String(error)}`) }
    const goal = this.goalOf(session.id)
    goal.ensure(agent)
    goal.holdForDesign(agent)
    if (notify && this.busy(agent)) void this.track(this.tell(agent, 'notice', designWaitText(run.isRefactor), 'The campaign design waits for your approval'))
    this.changed(session)
  }

  /**
   * The person's decision on the campaign's own design approval (L5): from the pane through A11's
   * approve and request-changes routes (`campaignApprovalHandler`), or the typed words "approve
   * design". Approve: the design is approved with its terms (the approval run record the next load
   * reads back, R2-1), the oracle is recorded, the design gate is lifted and the plan stage begins.
   * Request changes: the note goes to the orchestrator as the person's message, no approval is open
   * while it revises, and the design goes back to the person when its turn ends. Never from a child
   * session, a view, a campaign that is stopped short, or while the records could not be read.
   */
  async designDecision(agent: AgentLike, approvalId: string, decision: CampaignDecision): Promise<CampaignDecisionResult> {
    const session = agent.session
    const refuse = (status: number, code: string, message: string): CampaignDecisionResult => ({ ok: false, status, code, message })
    if (this.host.isChild(session)) return refuse(400, 'child', 'Approvals are made in the main session.')
    if (this.views.has(session.id)) return refuse(409, 'view', 'This session only shows the campaign; approve its design in the session that runs it.')
    const run = this.campaigns.get(session.id)
    if (run === undefined || approvalId !== campaignApprovalId(run.id)) return refuse(409, 'closed', 'This approval is no longer open.')
    if (!run.consentKnown) return refuse(409, 'records', RECORDS_UNREADABLE_TEXT)
    if (!this.designApprovalOpen(run) || this.deciding.has(run.id)) return refuse(409, 'closed', 'This approval is no longer open.')
    this.deciding.add(run.id)
    try {
      const goal = this.goalOf(session.id)
      // A run the person paused stays paused: the record only carries the decision.
      const liveRun = this.host.liveOf(session).run
      const state = liveRun !== null && liveRun.id === run.id && liveRun.state === 'paused' ? 'paused' as const : 'running' as const
      if (decision.changes) {
        const note = decision.note.trim()
        if (note === '') return refuse(400, 'no-note', 'Write what should change.')
        this.revising.add(run.id)
        this.appendRun(session, { id: run.id, kind: run.runKind(), state, phase: 'design', goal: goal.view(agent)?.id ?? null, note: DESIGN_CHANGES_NOTE })
        this.host.card(session, clip(`Changes requested for the campaign design: ${note}`, 400), 'Changes requested')
        // The orchestrator revises the design document: its goal runs again until that turn ends.
        goal.ensure(agent)
        goal.releaseDesignGate(agent)
        await this.tell(agent, 'person', note)
        this.changed(session)
        return { ok: true }
      }
      // R3-1: an approval the host cannot mark would be gone after the next load; it is not taken.
      if (this.seal(run.id, 'check') === null) return refuse(503, 'no-key', NO_KEY_TEXT)
      if (typeof decision.choice === 'string' && /^offline[ -]only$/iu.test(decision.choice.trim())) await run.setNetwork('offline-only')
      // Pass 1 R4-3: the narrowest of the record and the person's newest recorded choice is approved,
      // so a campaign.json rewritten to "allow listed" after the person chose offline is not taken.
      const recorded = await this.readEvents(session.id)
      if (recorded !== null && consentOf(recorded, run.id, new Date(this.now()).toISOString(), this.deps.sign).offline === true && run.record.design.network !== 'offline-only') await run.setNetwork('offline-only')
      const approvedAt = new Date(this.now()).toISOString()
      await run.markApproved(approvedAt)
      if (!run.approved) return refuse(409, 'closed', run.hostFields.stop?.message ?? 'This approval is no longer open.')
      // R2-1, R3-1: the approval and its terms live in the session's records, marked by the host; a
      // load reads them back from there. The third trace is the host's file in the campaign folder.
      this.appendRun(session, { id: run.id, kind: run.runKind(), state, phase: 'planning', goal: goal.view(agent)?.id ?? null, note: this.seal(run.id, run.approvalNote()) ?? run.approvalNote() })
      await run.noteApprovalTrace(decision.by, approvedAt)
      this.host.card(session, `Campaign design approved ${decision.by === 'chat' ? 'in chat' : 'from the pane'}: ${run.record.pair.from} to ${run.record.pair.to}. Compiling ${run.record.design.network === 'offline-only' ? 'runs offline only' : 'may download from the registries the design lists, offline first'}.`, decision.by === 'chat' ? 'Approved in chat' : 'Approved from the pane')
      this.planTurns.delete(run.id)
      this.kitRetries.delete(run.id)
      this.changed(session)
      // Module tasks that are already there start the units at once.
      const body = this.host.body(session)
      if (body !== null) await this.bodyChanged(session, body)
      return { ok: true }
    } finally {
      this.deciding.delete(run.id)
    }
  }

  /** The orchestrator's revision turn ended: the design is newer now and waits for the person again. */
  private async designRevised(agent: AgentLike, run: CampaignRun): Promise<void> {
    const session = agent.session
    if (!this.revising.delete(run.id)) return
    if (this.campaigns.get(session.id) !== run || run.readOnly || run.stage !== 'design' || run.approved) return
    // The gate first, in the same tick as the turn end (no further round starts); the turn that just ended gets no notice.
    this.openDesign(agent, run, false)
    await run.noteDesignRevised()
    this.appendRun(session, { id: run.id, kind: run.runKind(), state: 'running', phase: 'design', goal: this.goalOf(session.id).view(agent)?.id ?? null, note: DESIGN_REVISED_NOTE })
    this.changed(session)
  }

  /**
   * A root turn ended in the plan stage (design approved, units not started): the module tasks are
   * looked at again; after PLAN_TURNS_LIMIT such turns without a task for every module the units
   * start anyway (a model that did not finish the plan must not leave the campaign with no agents),
   * unless the run is paused or waits for the person.
   */
  private async planTurnEnded(agent: AgentLike, run: CampaignRun): Promise<void> {
    const session = agent.session
    const turns = (this.planTurns.get(run.id) ?? 0) + 1
    this.planTurns.set(run.id, turns)
    const body = this.host.body(session)
    if (body !== null) await this.bodyChanged(session, body)
    if (this.campaigns.get(session.id) !== run || run.readOnly || run.stage !== 'design' || !run.approved || run.plan === null || run.hostFields.stop !== null) return
    if (turns < PLAN_TURNS_LIMIT) return
    // The units are being started already (the install or the baseline still runs): no second start, no card.
    if (this.beginning.has(run.id)) return
    const live = this.host.liveOf(session).run
    if (live === null || live.id !== run.id || live.state !== 'running') return
    this.planTurns.delete(run.id)
    this.host.card(session, PLAN_FALLBACK_TEXT)
    await this.beginUnits(agent, run)
  }

  /**
   * A root agent appeared (new, opened at start, restarted, forked): fold the campaign's ledger and
   * go on, as its one writer. A fork, a session whose campaign another live session drives, or a
   * campaign whose writer lock another live Cortex process holds is shown read-only instead. A load
   * whose agent was disposed meanwhile installs nothing (fix 9); a newer agent of the session waits
   * for that load and then loads afresh.
   */
  async agentCreated(agent: AgentLike, info?: { source: unknown; governing: SessionLike | undefined }): Promise<void> {
    void info
    const session = agent.session
    if (this.disposed || this.host.isChild(session)) return
    const inFlight = this.loads.get(session.id)
    if (inFlight !== undefined && inFlight.agent !== agent) await inFlight.job.catch(() => undefined)
    if (this.campaigns.has(session.id) || this.views.has(session.id) || this.starting.has(session.id)) return
    if (!this.stillLive(session, agent)) return
    const job = this.load(agent)
    this.loads.set(session.id, { agent, job })
    try { await job } finally { if (this.loads.get(session.id)?.job === job) this.loads.delete(session.id) }
    // R3-3: the open campaigns of this workspace that nobody drives are known before the first write
    // (read after the session's own campaign was loaded, so that one is not read twice).
    if (this.stillLive(session, agent)) this.scanUndriven(session, this.host.rootOf(session))
  }

  /** The current root agent of the session is still this one (it was not disposed while a load awaited). */
  private stillLive(session: SessionLike, agent: AgentLike): boolean {
    return this.host.agentOf(session.id) === agent
  }

  private async load(agent: AgentLike): Promise<void> {
    const session = agent.session
    const live = this.host.liveOf(session)
    const run = live.run
    if (run !== null && isCampaignRunId(run.id) && run.state === 'cancelled') { await this.noteStopFromLog(session); return }
    if (run === null || !isCampaignRunId(run.id) || !OPEN_RUN.has(run.state)) return
    const workspace = this.host.rootOf(session)
    this.starting.add(session.id)
    // R2-4: the campaign id is claimed before the first await; the target folder once it is read.
    const ownsId = this.claim(workspace, 'id', run.id, session.id)
    let target: string | null = null
    try {
      const loaded = await CampaignRun.load(session, workspace, run.id, this.campaignDeps(session), { recover: false, open: false })
      if (loaded === null) return
      // R2-1: approval, terms and pane traces from the records (in memory first; a writer saves them below).
      loaded.readOnly = true
      const events = await this.readEvents(session.id)
      const change = await loaded.applyConsent(await this.consentFor(loaded, events))
      // Fix 9: the agent was disposed while the load awaited: nothing is installed, the claims go back.
      if (!this.stillLive(session, agent)) return
      const ownsTarget = this.claim(workspace, 'target', loaded.record.targetRoot, session.id)
      if (ownsTarget) target = loaded.record.targetRoot
      // R2-9: a fork stays a fork across reopens: its session never made this campaign id.
      const forked = session.header.isSeeded === true && !this.owns(session, loaded, events)
      const why: ViewReason | null = forked ? 'fork'
        : !ownsId || !ownsTarget || this.writerFor(workspace, loaded.id, loaded.record.targetRoot, session.id) !== null ? 'other-session'
          : await loaded.lockHolder() !== null ? 'other-window' : null
      if (!this.stillLive(session, agent)) return
      if (why !== null) {
        // R2-2: inherited or lost campaign workers of this session end here; the view drives nothing.
        this.endPhantomTags(session, null)
        this.views.set(session.id, { run: loaded, why, loadedAt: this.now(), free: false })
        this.changed(session)
        return
      }
      loaded.readOnly = false
      await loaded.store.open()
      if (change.dirty) await loaded.persist()
      this.consentCards(session, loaded, change)
      await loaded.recoverAfterRestart()
      await loaded.takeLock()
      await loaded.noteSession(session.id)
      // Fix 9: disposed during the writes above: the lock goes back and nothing is installed.
      if (!this.stillLive(session, agent)) { await loaded.retire(); return }
      this.campaigns.set(session.id, loaded)
      // L3, L6: the role agents of the run before the restart are gone; their tags end now (A12's
      // reconcile leaves campaign roles to this host), before the engine starts new ones.
      this.endPhantomTags(session, loaded)
      const goal = this.goalOf(session.id)
      const view = goal.view(agent)
      // R4-3: the loop's fork or second-driver pause is no person's pause: this session writes the
      // campaign, so a driving record ends that pause (the loop's `adopted`) and the engine goes on.
      const loopPause = run.state === 'paused' && loopViewPause(lastRunNote(events, run.id))
      const paused = run.state === 'paused' && !loopPause
      if (loopPause) this.appendRun(session, { id: loaded.id, kind: loaded.runKind(), state: this.designApprovalOpen(loaded) ? 'waiting_human' : 'running', phase: run.phase, goal: view?.id ?? null, note: DRIVES_NOTE })
      if (paused) loaded.pause()
      // A restart that hit a decision round: the goal is active and disarmed; the loop's restart
      // path resumes it, and that round is the only one (it is held again once admitted).
      if (view !== undefined && view.phase === 'active' && loaded.stage === 'running') goal.holdAfterNextRound(agent, 'Resumed after a restart')
      if (loaded.stage === 'inventory') {
        // An interrupted inventory runs again, and its end writes the design run record and opens
        // the design approval, as on the first start.
        if (!paused && loaded.hostFields.stop === null) void this.track(loaded.startInventory().then(() => this.afterInventory(agent, loaded)))
      } else if (!paused) {
        // L6: the engine goes on whatever else the run waits for (a later design approval of one
        // task leaves the run waiting for the person; the units are not its to hold up). A restart
        // in that state used to leave the engine idle for good.
        loaded.restart(agent, this.host.settings().autoResume)
        // L5: a design that still waits for the person keeps its gate across the restart.
        if (this.designApprovalOpen(loaded)) this.openDesign(agent, loaded)
      }
      // Fix 3: records that could not be read are read again from a timer, whatever the body does.
      if (!loaded.consentKnown) {
        this.consentTried.set(loaded.id, this.now())
        this.consentTries.delete(loaded.id)
        this.scheduleConsentRetry(session, loaded)
      }
      this.changed(session)
    } finally {
      this.starting.delete(session.id)
      if (ownsId) this.unclaim(workspace, 'id', run.id, session.id)
      if (target !== null) this.unclaim(workspace, 'target', target, session.id)
    }
  }

  /**
   * Fix 3: read the records of a writer whose consent was not known again after CONSENT_RETRY_MS,
   * up to CONSENT_RETRY_LIMIT times (unref'd host timers), then one card says they could not be read.
   */
  private scheduleConsentRetry(session: SessionLike, run: CampaignRun): void {
    const tries = (this.consentTries.get(run.id) ?? 0) + 1
    if (tries > CONSENT_RETRY_LIMIT) {
      this.consentTries.delete(run.id)
      this.host.card(session, RECORDS_UNREADABLE_TEXT)
      return
    }
    this.consentTries.set(run.id, tries)
    const fire = (): void => {
      if (this.campaigns.get(session.id) !== run || run.consentKnown || run.readOnly) return
      const agent = this.host.agentOf(session.id)
      if (agent === undefined) return
      void this.track(this.retryConsent(session, run, agent, true))
    }
    this.later(fire, CONSENT_RETRY_MS)
  }

  /**
   * The records of a writer's campaign could not be read at its load (R2-1): read them again (from
   * the retry timer, or at most every CONSENT_RETRY_MS from a body change); once they confirm the
   * approval the units go on.
   */
  private async retryConsent(session: SessionLike, run: CampaignRun, agent: AgentLike, timer = false): Promise<void> {
    if (run.consentKnown || run.readOnly) return
    const tried = this.consentTried.get(run.id)
    if (!timer && tried !== undefined && this.now() - tried < CONSENT_RETRY_MS) return
    this.consentTried.set(run.id, this.now())
    const change = await run.applyConsent(await this.consentFor(run, await this.readEvents(session.id)))
    if (this.campaigns.get(session.id) !== run) return
    if (!run.consentKnown) {
      if (timer) this.scheduleConsentRetry(session, run)
      return
    }
    this.consentTried.delete(run.id)
    this.consentTries.delete(run.id)
    this.consentCards(session, run, change)
    const live = this.host.liveOf(session).run
    if (run.stage === 'running' && live?.id === run.id && live.state === 'running') run.restart(agent, this.host.settings().autoResume)
    this.changed(session)
  }

  /**
   * Read every view again from disk (R2-8), at most every VIEW_REFRESH_MS each: the fold and counts
   * of the moment, and whether anything still drives the campaign (a live writer or a fresh lock).
   */
  async refreshViews(): Promise<void> {
    if (this.disposed) return
    for (const [sessionId, view] of [...this.views]) {
      const agent = this.host.agentOf(sessionId)
      if (agent !== undefined) await this.refreshView(agent.session, view)
    }
  }

  /**
   * One view read again (R2-8, fix 8): only what changed is read (new ledger lines, the evidence of
   * the units they name, the record when its size or time moved); a full load only when the ledger
   * shrank or the plan changed. The view keeps the consent of its first load, so a refresh never
   * shows a forged approval or stage.
   */
  private async refreshView(session: SessionLike, view: CampaignView): Promise<void> {
    if (this.now() - view.loadedAt < VIEW_REFRESH_MS) return
    view.loadedAt = this.now()
    const workspace = this.host.rootOf(session)
    // A view made from a writer (its lock went to another window) takes its consent from the records once.
    if (view.run.appliedConsent === undefined) view.run.appliedConsent = await this.consentFor(view.run, await this.readEvents(session.id))
    const consent = view.run.appliedConsent
    let run = view.run
    const outcome = await run.refreshFromDisk().catch(() => 'reload' as const)
    if (outcome === 'reload') {
      const fresh = await CampaignRun.load(session, workspace, view.run.id, this.campaignDeps(session), { recover: false, open: false })
      if (fresh === null) return
      fresh.readOnly = true
      await fresh.applyConsent(consent ?? null)
      run = fresh
    }
    const free = run.stage === 'cancelled' || run.stage === 'done'
      ? false
      : this.writerFor(workspace, run.id, run.record.targetRoot, session.id) === null && await run.lockHolder() === null
    if (this.views.get(session.id) !== view) return
    const changed = run !== view.run || free !== view.free || outcome === 'changed'
    this.views.set(session.id, { ...view, run, free })
    if (changed) this.changed(session)
  }

  /**
   * The session's root agent was disposed (R2-11): its campaign writes nothing more and gives its
   * writer lock back, its view goes, and the next agent of the session loads the campaign afresh.
   * A load still in flight for it finds the agent gone and installs nothing (fix 9).
   */
  agentDisposed(agent: AgentLike): void {
    const session = agent.session
    if (this.disposed || this.host.isChild(session)) return
    // A new agent of the session that is already live keeps what it loaded.
    const current = this.host.agentOf(session.id)
    if (current !== undefined && current !== agent) return
    const run = this.campaigns.get(session.id)
    if (run !== undefined) {
      this.campaigns.delete(session.id)
      this.kitRetries.delete(run.id)
      this.kitRefused.delete(run.id)
      this.consentTried.delete(run.id)
      this.consentTries.delete(run.id)
      this.revising.delete(run.id)
      this.planTurns.delete(run.id)
      this.kitAskAt.delete(run.id)
      this.retireRun(run)
    }
    this.views.delete(session.id)
    this.pending.delete(session.id)
    this.countLedgerWriters()
  }

  /** A pane approval trace of this session: kept for the campaign's design task (P1-3). */
  private async onApprovalTrace(session: SessionLike, record: AidlcRecords['plugin:aidlc/run']): Promise<void> {
    const run = this.campaigns.get(session.id)
    if (run === undefined || record.id !== run.id || record.note === null) return
    const task = /^Design for Task (\d+) /u.exec(record.note)?.[1]
    if (task === undefined || record.note !== approvalTraceNote(`Design for Task ${task}`, false)) return
    await run.notePaneApproval(Number(task), new Date(this.now()).toISOString())
    const body = this.host.body(session)
    if (body !== null) await this.bodyChanged(session, body)
  }

  /**
   * Does the kit, read fresh now, agree that the design approval of this task is satisfied: the
   * task's last review is a design APPROVE and the task no longer waits for a design approval?
   * The kit checks the seal (with the host's review key, A02); a parsed file alone never counts.
   * `failed` is no answer (the kit failed, threw or timed out, or its output did not parse): it is
   * never remembered as a refusal, and the check is tried again.
   */
  private async kitVerdict(session: SessionLike, task: number): Promise<'agrees' | 'refuses' | 'failed'> {
    try {
      const outcome = await this.host.kit(this.host.rootOf(session), { kind: 'resume' }, { share: 'fresh' })
      if (!outcome.ok) return 'failed'
      const resume = readResume(outcome.json)
      if (resume === null) return 'failed'
      const entry = resume.tasks.find(t => t.id === task)
      if (entry === undefined || entry.lastReview === null) return 'refuses'
      const approved = entry.lastReview.gate.toLowerCase() === 'design' && /^approve/iu.test(entry.lastReview.verdict)
      return approved && (entry.blocking === null || !entry.blocking.designApproval) ? 'agrees' : 'refuses'
    } catch (error) {
      this.host.logger.warn(`campaign: the kit could not confirm the design approval: ${String(error)}`)
      return 'failed'
    }
  }

  /**
   * The kit failed while checking the design approval: ask again after a backoff (KIT_RETRY_MS, at
   * most that many times for one task, review and trace; a later body change asks again too).
   */
  private retryKit(session: SessionLike, run: CampaignRun, asked: string): void {
    const prev = this.kitRetries.get(run.id)
    const count = prev?.key === asked ? prev.count + 1 : 1
    const delay = KIT_RETRY_MS[count - 1]
    if (delay === undefined) return
    this.kitRetries.set(run.id, { key: asked, count })
    const fire = (): void => {
      if (this.campaigns.get(session.id) !== run || run.approved) return
      const body = this.host.body(session)
      if (body !== null) void this.track(this.bodyChanged(session, body))
    }
    this.later(fire, delay)
  }

  /** The body was published: the design approval, the written plan, a finished run. */
  async bodyChanged(session: SessionLike, body: AidlcBody): Promise<void> {
    if (this.disposed) return
    const view = this.views.get(session.id)
    if (view !== undefined) { await this.refreshView(session, view); return }
    const run = this.campaigns.get(session.id)
    const agent = this.host.agentOf(session.id)
    if (run === undefined || agent === undefined || run.readOnly) return
    if (!run.consentKnown) { await this.retryConsent(session, run, agent); if (!run.consentKnown) return }
    if (run.stage === 'design' && !run.approved && !run.held && !this.approving.has(run.id)) {
      // Only the campaign's own design task counts: another task's approval never opens the builds
      // and downloads of the campaign (B.4 network consent). And only the pane's approval of it,
      // confirmed by the kit now, counts: a review record written into the task file does not (P1-3).
      const drafted = run.hostFields.designDraftedAt === null ? Number.NaN : Date.parse(run.hostFields.designDraftedAt)
      const task = Number.isNaN(drafted) ? null : this.designTaskOf(run, body)
      const sealed = task === null ? null : task.reviews
        .filter(r => r.gate === 'design' && r.state === 'approve' && r.mode === 'human' && r.sealed_at !== null && Date.parse(r.sealed_at) >= drafted)
        .map(r => r.sealed_at!)
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null
      // One kit read per (task, review, pane trace): a rebuild that changed none of them does not ask again.
      const asked = task === null ? '' : `${task.id}:${sealed ?? ''}:${run.hostFields.paneApprovals.length}`
      if (task !== null && sealed !== null && run.paneApproved(task.id, drafted) && this.kitRefused.get(run.id) !== asked) {
        this.approving.add(run.id)
        let failed = false
        try {
          const verdict = await this.kitVerdict(session, task.id)
          // Only a definite "not approved" is remembered; a kit failure is asked again (one retry
          // after a backoff), so a passing hiccup never blocks the approval for good.
          if (verdict === 'refuses') this.kitRefused.set(run.id, asked)
          failed = verdict === 'failed'
          // The writer lock may have gone to another window while the kit answered.
          if (verdict === 'agrees' && !run.approved && !run.readOnly) {
            this.kitRetries.delete(run.id)
            if (this.seal(run.id, 'check') === null) {
              // Said once for this (task, review, trace); a later body change with a new one asks again.
              this.kitRefused.set(run.id, asked)
              this.host.card(session, NO_KEY_TEXT)
            } else {
              await run.markApproved(sealed)
              // R2-1, R3-1: the approval and its terms live in the session's records, marked by the host.
              this.appendRun(session, { id: run.id, kind: run.runKind(), state: 'running', phase: 'planning', goal: this.goalOf(session.id).view(agent)?.id ?? null, note: this.seal(run.id, run.approvalNote()) ?? run.approvalNote() })
              await run.noteApprovalTrace('kit', sealed)
            }
          }
        } finally {
          this.approving.delete(run.id)
        }
        if (failed) this.retryKit(session, run, asked)
      }
    }
    if (run.readOnly) return
    if (run.stage === 'design' && run.approved && run.plan !== null && run.hostFields.stop === null) {
      const mapped = this.taskModules(run, body)
      if (run.plan.modules.length > 0 && run.plan.modules.every(m => [...mapped.values()].includes(m.id))) await this.beginUnits(agent, run)
    }
    const live = this.host.liveOf(session)
    if (live.run?.id === run.id && live.run.state === 'finished') await this.finish(session, run)
  }

  /**
   * "Check again" on an integrity hold (R2-1: the records are read again and compared; the hold is
   * lifted only when the checks are as recorded) or a baseline stop (R2-7: measured again). Null
   * when the campaign goes on, else what still stops it.
   */
  private async checkAgain(agent: AgentLike, run: CampaignRun): Promise<string | null> {
    const code = run.hostFields.stop?.code
    if (code === 'baseline') return run.retryBaseline()
    if (code !== 'integrity') return null
    const consent = await this.consentFor(run, await this.readEvents(agent.session.id))
    if (consent === null) return RECORDS_UNREADABLE_TEXT
    // The person restored the checks on disk: they are compared as they are there now.
    await run.rereadIntegrity()
    const change = await run.applyConsent(consent)
    if (change.corrected !== null) this.host.card(agent.session, changedOutsideText(change.corrected, `${run.relDir}/campaign.json`))
    if (run.held) return run.hostFields.stop?.message ?? RECORDS_UNREADABLE_TEXT
    // R3-3: the carried tests and the runner configuration in the workspace are as approved again too.
    const still = await run.oracleHold(true)
    if (still !== null) return still
    if (run.stage === 'running') run.restart(agent, true)
    this.changed(agent.session)
    return null
  }

  /**
   * The run finished (A11): done when the engine's own checks pass (N10, R3-5: every unit settled,
   * the final target checked, G-VAL or the person's waiver); otherwise one card says why not.
   * `fresh`: a new finished record (not a body rebuild): the check runs again, and the run is opened
   * again when the campaign is not done, so the work can go on.
   */
  private async finish(session: SessionLike, run: CampaignRun, fresh = false): Promise<void> {
    if (run.stage === 'done') return
    const done = await run.markDone(undefined, fresh)
    if (done) { this.notDoneShown.delete(run.id); return }
    const problem = run.doneProblem ?? run.takenBack
    if (problem !== null) {
      // N10, R3-5: units still in work, or the engine's check of the final target failed.
      if (this.notDoneShown.get(run.id) === problem) return
      this.notDoneShown.set(run.id, problem)
      this.host.card(session, clip(`The campaign is not done: ${noEndPeriod(problem)}. ${run.stage === 'integrating' ? 'The orchestrator fixes it and closes the run again.' : 'The engine goes on with the units.'}`, 400))
      return
    }
    const gval = run.hostFields.gval
    if (gval === null || gval.pass) return
    const said = gval.findings.join('; ')
    if (this.notDoneShown.get(run.id) === said) return
    this.notDoneShown.set(run.id, said)
    this.host.card(session, `The campaign is not done: G-VAL does not pass (${said}). Fix the parked or weakly checked units, or accept the evidence as it is with Accept the evidence in the AIDLC pane.`)
  }

  private async beginUnits(agent: AgentLike, run: CampaignRun): Promise<void> {
    // One start at a time per run: `startUnits` awaits the oracle, the scaffold, the install and the
    // suite baseline before the stage is "running", and a body change, a turn end, the approval or
    // "Check again" meanwhile would start it a second time (two installs, two records, two notices).
    if (this.beginning.has(run.id)) return
    this.beginning.add(run.id)
    let problem: string | null
    try { problem = await run.startUnits(agent) } finally { this.beginning.delete(run.id) }
    this.planTurns.delete(run.id)
    // L6: a root turn still running does not end by the goal block; it is told that the units are the engine's.
    if (problem === null && this.busy(agent)) void this.track(this.tell(agent, 'notice', engineOwnsText(run.isRefactor), `The campaign engine ${unitWords(run.isRefactor).verbs} the units`))
    const state = problem === null ? 'running' : 'paused'
    this.appendRun(agent.session, {
      id: run.id, kind: run.runKind(), state, phase: 'implementation', goal: this.goalOf(agent.session.id).view(agent)?.id ?? null,
      note: problem === null ? `The engine ${unitWords(run.isRefactor).verbs} the units` : clip(`${STOP_LEAD}${problem}`, 400),
    })
  }

  /** Append a run record of the campaign's own (its echo is not taken for a person's action). */
  private appendRun(session: SessionLike, data: AidlcRecords['plugin:aidlc/run']): void {
    // A11 item 28: every campaign run record carries its phase (a stopped campaign goes on as a plan).
    if (this.disposed) return
    const stamped = data.phase === null && isCampaignRunId(data.id) ? { ...data, phase: this.phaseOf(session, data) } : data
    this.ownRun.add(session.id)
    try { this.host.append(session, 'plugin:aidlc/run', stamped) } finally { this.ownRun.delete(session.id) }
  }

  /** The phase of a campaign run record that names none: the campaign's stage, planning once it is cancelled. */
  private phaseOf(session: SessionLike, data: AidlcRecords['plugin:aidlc/run']): AidlcRecords['plugin:aidlc/run']['phase'] {
    if (data.state === 'cancelled') return 'planning'
    const run = this.campaigns.get(session.id)
    if (run === undefined || run.id !== data.id) return null
    switch (run.stage) {
      case 'inventory': return 'intake'
      case 'design': return run.approved ? 'planning' : 'design'
      case 'running': return 'implementation'
      case 'integrating': return 'validation'
      default: return null
    }
  }

  /** A run record of this session written by someone else: pause, resume, finish, a person's "Check again" or "Retry". */
  private async onRunRecord(agent: AgentLike, data: AidlcRecords['plugin:aidlc/run']): Promise<void> {
    const run = this.campaigns.get(agent.session.id)
    if (run === undefined || data.id !== run.id) return
    const goal = this.goalOf(agent.session.id)
    // The loop's resume route ("Check again", "Retry", Resume) writes `waiting_human` instead of
    // `running` while a kit approval or an orchestrator question is open (the sign-off state with
    // one approval per module): both mean that the run goes on. The loop writes `waiting_human` on
    // its own only from running or held, never while the run is paused or stopped.
    const goes = data.state === 'running' || data.state === 'waiting_human'
    if (data.state === 'paused' && loopViewPause(data.note)) {
      // R4-3: the loop took this session for a fork or a second driver, but it writes the campaign:
      // no person paused it. A driving record ends the loop's pause (`adopted`); the engine goes on.
      this.appendRun(agent.session, { id: run.id, kind: run.runKind(), state: this.designApprovalOpen(run) ? 'waiting_human' : 'running', phase: data.phase, goal: goal.view(agent)?.id ?? null, note: DRIVES_NOTE })
      this.changed(agent.session)
    } else if (data.state === 'paused' && run.stage === 'running' && run.hostFields.stop === null) {
      // A person's pause (B.4a): claims stop, in-flight steps are cancelled, and the goal moves to
      // paused (an engine hold is lifted first, since the goal service pauses only an active goal).
      run.pause()
      goal.pause(agent)
      this.changed(agent.session)
    } else if (goes && run.hostFields.stop?.code === 'provider') {
      // "Retry" after a provider outage (P3-6): the circuit closes and the engine claims again.
      if (run.isPaused) {
        goal.resumeByPerson(agent, run.stage === 'running', ENGINE_MESSAGES.inFlight(run.inFlight))
        run.resume(agent)
      }
      await run.closeCircuit()
      this.changed(agent.session)
    } else if (goes && run.isPaused) {
      // The person resumed: the goal is resumed and held again while the engine owns the stage.
      goal.resumeByPerson(agent, run.stage === 'running', ENGINE_MESSAGES.inFlight(run.inFlight))
      run.resume(agent)
      this.changed(agent.session)
    } else if (goes && (run.hostFields.stop?.code === 'integrity' || run.hostFields.stop?.code === 'baseline')) {
      // "Check again" on a held campaign (R2-1) or a baseline that could not run (R2-7).
      const problem = await this.checkAgain(agent, run)
      if (problem === null) {
        if (run.stage === 'running') goal.holdForEngine(agent, ENGINE_MESSAGES.inFlight(run.inFlight))
      } else {
        goal.holdForToolchain(agent, problem.slice(0, 200))
        this.appendRun(agent.session, { id: run.id, kind: run.runKind(), state: 'paused', phase: data.phase, goal: goal.view(agent)?.id ?? null, note: clip(`${STOP_LEAD}${problem}`, 400) })
      }
      this.changed(agent.session)
    } else if (goes && run.hostFields.stop?.code === 'tier') {
      // R3-1: "Check again" on a campaign stopped at the inventory (the person renamed a colliding
      // file, fixed what the inventory failed on): the code base is read again.
      this.inventoryAgain(agent, run)
    } else if (goes && run.hostFields.stop !== null) {
      // "Check again" after installing the toolchain (the loop's resume route writes a running record).
      const stop = run.hostFields.stop
      // R3-8, R3-9: a setup or agents stop of the unit loop is lifted and the engine claims again (a
      // failure that is still there stops it again with its card); one found while the units were
      // being started starts them again.
      if ((stop?.code === 'setup' || stop?.code === 'agents') && run.stage === 'running' && await run.retryStop()) {
        goal.holdForEngine(agent, ENGINE_MESSAGES.inFlight(run.inFlight))
        this.changed(agent.session)
        return
      }
      if (stop?.code === 'toolchain') await run.probe()
      if ((stop?.code === 'toolchain' || (stop?.code === 'setup' && run.stage === 'design')) && run.record.toolchain?.ok === true && run.approved && run.plan !== null) await this.beginUnits(agent, run)
      else {
        // Still missing (or a stop the probe cannot lift): the goal goes back to its hold, nothing runs.
        // R3-1: the stop message may come from the workspace, so the note has a fixed lead.
        const message = stop?.message ?? 'The target toolchain is missing'
        goal.holdForToolchain(agent, message.slice(0, 200))
        this.appendRun(agent.session, { id: run.id, kind: run.runKind(), state: 'paused', phase: data.phase, goal: goal.view(agent)?.id ?? null, note: clip(`${STOP_LEAD}${message}`, 400) })
        this.changed(agent.session)
      }
    } else if (goes && run.stage === 'running' && !run.isPaused && run.hostFields.stop === null && (!run.isClaiming || run.stallReason() !== null)) {
      // L6: the run is running and the engine claims nothing (the run waited for a person across a
      // restart), or the person pressed "Check again" on a unit loop that did not advance: the
      // records are read again when they were not readable, and the engine claims again.
      if (!run.consentKnown) await this.retryConsent(agent.session, run, agent)
      run.nudge()
      this.changed(agent.session)
    } else if (data.state === 'finished') {
      // The kit's waiver path (the finished record's code, or exactly WAIVER_NOTE on an older record) accepts evidence that misses G-VAL.
      if (isWaiver(data)) run.waived = true
      await this.finish(agent.session, run, true)
    } else if (data.state === 'cancelled' && run.stage !== 'cancelled') {
      await run.stop()
      await this.dropStopped(agent.session, run)
    }
  }

  // ---- detection (B.1) and the typed phrases -------------------------------------------------------------

  private summaryOf(root: string): Promise<WorkspaceSummary> | null {
    if (this.deps.summarize === null) return null
    const held = this.summaries.get(root)
    if (held !== undefined && this.now() - held.at < SUMMARY_TTL_MS) return held.summary
    const summary = this.deps.summarize(root)
    const entry = { at: this.now(), summary }
    this.summaries.set(root, entry)
    // A06 item 3: a scan that learned nothing (out of time before its first path) is not kept, so one
    // slow scan does not pin an unknown workspace for the whole cache time.
    const forget = (): void => { if (this.summaries.get(root) === entry) this.summaries.delete(root) }
    void summary.then(found => { if (found.truncated && found.paths === 0) forget() }, forget)
    return summary
  }

  /** One person's message of a root session: phrases first, then the campaign track of the scorer. */
  async onUserText(agent: AgentLike, text: string, person = false): Promise<void> {
    const session = agent.session
    if (text.trim() === '') return
    const settings = this.host.settings()
    if (!settings.enabled) return
    const live = this.host.liveOf(session)
    const run = this.campaigns.get(session.id)
    // L5: the person may approve the open campaign design by its words (the pane's Approve does the same).
    if (person && run !== undefined && APPROVE_PHRASE.test(text.trim()) && this.designApprovalOpen(run)) {
      const result = await this.designDecision(agent, campaignApprovalId(run.id), { changes: false, note: '', by: 'chat' })
      if (!result.ok) this.host.card(session, result.message)
      return
    }
    const state = {
      active: this.host.isActive(session),
      campaign: this.activeCampaign(session.id),
      suppressed: live.detect?.stopped === true || run?.stage === 'cancelled',
      mentioned: { campaign: this.mentioned.has(session.id) || live.detect !== null, general: true },
    }
    const detectSettings = { autoStart: settings.autoStart, campaignDetect: settings.campaignDetect }
    const phrase = parseCampaignPhrase(text)
    let campaign: IntentResult | null = null
    let summary: WorkspaceSummary | null = null
    if (phrase === null && settings.campaignDetect && !state.campaign && (!state.suppressed || liftsSuppression(text))) {
      const pending = this.summaryOf(this.host.rootOf(session))
      if (pending === null) return
      summary = await pending
      campaign = scoreIntent(text, summary)
    }
    let decision = decideDetection({ text, campaign, general: null, settings: detectSettings, session: state })
    if (decision.action === 'ask') {
      const ask = this.deps.ask ?? null
      const answer = ask === null || summary === null ? null : await ask(agent, buildBorderlinePrompt(text, summary)).catch(() => null)
      const verdict = answer === null ? { ok: false as const, reason: 'no answer' } : parseBorderlineAnswer(answer)
      decision = decideDetection({ text, campaign, general: null, settings: detectSettings, session: state, verdict })
    }
    switch (decision.action) {
      case 'stop-campaign': await this.stop(agent); return
      case 'start-campaign': await this.startByPerson(agent); return
      case 'mention': {
        // L5: the mention card says "start campaign", so the detection it is about is kept for that.
        const detect = toDetectRecord(decision.result, summary, this.now())
        if (detect.kind !== 'general') this.mentions.set(session.id, detect)
        if (this.mentioned.has(session.id)) return
        this.mentioned.add(session.id)
        this.host.card(session, mentionText(decision.result))
        return
      }
      case 'enter':
        if (decision.track !== 'campaign') return
        await this.enter(agent, toDetectRecord(decision.result, summary, this.now()), decision.activate)
        return
      default:
    }
  }

  /** A detection entered: switch AIDLC on if needed, write the detection, start the campaign. */
  async enter(agent: AgentLike, detect: Detect, activate: boolean): Promise<void> {
    if (activate && !this.host.isActive(agent.session)) {
      // A11 item 15 (MASTER-PLAN A.8): a person's /aidlc off sticks: the detection is recorded as
      // stopped (no second detection), and no campaign starts.
      if (await personTurnedOff(this.host, agent.session)) {
        this.writeDetect(agent.session, stoppedDetect(detect))
        return
      }
      this.host.append(agent.session, 'plugin:aidlc/activate', { on: true, by: 'auto', reason: detect.kind === 'refactor' ? 'A refactor campaign was detected' : 'A translation campaign was detected' })
    }
    await this.startFromDetect(agent, detect, false)
  }

  /**
   * Start a campaign from a detection (written already by someone else, or written here). Another
   * live session (or Cortex window) writing a campaign into the same target folder of this
   * workspace refuses it with a card, before anything is written (S2-1).
   */
  async startFromDetect(agent: AgentLike, detect: Detect, written: boolean): Promise<CampaignRun | null> {
    const session = agent.session
    if (this.activeCampaign(session.id)) return null
    this.starting.add(session.id)
    const workspace = this.host.rootOf(session)
    const claimed: { kind: 'id' | 'target'; value: string }[] = []
    try {
      const paths = detect.kind === 'refactor' ? await this.deps.files.list(workspace) : []
      const run = CampaignRun.fresh(session, workspace, detect, this.host.settings().campaignWorkers, this.campaignDeps(session), paths)
      if (run === null) {
        // N3: no adapter covers the pair, so no campaign starts. The detection is recorded as stopped
        // (also over an unstopped one somebody else wrote): the loop reads an unstopped campaign
        // detection as a campaign about to start, skips its own start and drops later messages, and
        // every later message that scores high would draw this card again. Then the loop plans the
        // work as ordinary tasks.
        this.writeDetect(session, stoppedDetect(detect))
        this.host.card(session, `No campaign adapter covers ${detect.pair === null ? 'this pair' : `${detect.pair.from} to ${detect.pair.to}`} yet; the work runs as ordinary tasks.`)
        void this.track(Promise.resolve().then(() => this.continueOrdinary(agent, NO_ADAPTER_WHY, false)))
        return null
      }
      // R2-4: the id and the target folder are claimed at once (no await between the check and the claim).
      const refuse = (text: string): null => {
        // Recorded once as stopped, so the next message does not detect it again; nothing else is written.
        if (!written) this.writeDetect(session, stoppedDetect(detect))
        this.host.card(session, text)
        return null
      }
      for (const [kind, value] of [['id', run.id], ['target', run.record.targetRoot]] as const) {
        if (!this.claim(workspace, kind, value, session.id)) return refuse(SECOND_WRITER_TEXT)
        claimed.push({ kind, value })
      }
      if (await otherWindowWriter(this.deps.files, workspace, run.record.targetRoot, this.now()) !== null) return refuse(SECOND_WRITER_TEXT)
      // R2-3: any campaign still open on disk into the same folder, whatever its session or lock.
      const open = await openCampaignOnDisk(this.deps.files, workspace, run.record.targetRoot, run.id)
      if (open !== null) return refuse(openElsewhereText(open.id, open.pair, run.record.targetRoot))
      // Fix 9: the agent was disposed while the checks above awaited: nothing is written or started.
      if (!this.stillLive(session, agent)) return null
      if (!written) this.writeDetect(session, detect)
      const previous = this.campaigns.get(session.id)
      if (previous !== undefined && previous.id === run.id) return previous
      await run.open()
      await run.noteSession(session.id)
      if (!this.stillLive(session, agent)) {
        // Disposed while the folder was written: the campaign is closed (no session would ever drive
        // it, and an open record would refuse the next campaign into the same folder), its lock given back.
        await run.stop()
        return null
      }
      this.campaigns.set(session.id, run)
      // L5: the turn that made the request may still run and is not a goal round, so no gate stops it;
      // it is told at once that the work is the engine's.
      if (this.busy(agent)) void this.track(this.tell(agent, 'notice', campaignStartedText(run.isRefactor), 'A campaign was started'))
      const goal = this.goalOf(session.id)
      const ensured = goal.ensure(agent)
      this.appendRun(session, { id: run.id, kind: run.runKind(), state: 'running', phase: 'intake', goal: ensured.ok ? ensured.view.id : null, note: 'Campaign detected' })
      // One round for the orchestrator to acknowledge (B.4a); the engine holds the goal once it is admitted.
      // A11 item 28: not while the workspace is not set up for AIDLC yet: no round is spent before
      // "Set up AIDLC"; the engine holds the goal while it indexes, and the design gate follows.
      const installed = this.host.body(session)?.workspace.installed !== false
      if (ensured.ok && ensured.view.phase === 'active') {
        if (installed) goal.holdAfterNextRound(agent, 'The campaign was detected')
        else goal.holdForEngine(agent, ENGINE_MESSAGES.indexing)
      }
      this.changed(session)
      void this.track(run.startInventory().then(() => this.afterInventory(agent, run)))
      return run
    } finally {
      this.starting.delete(session.id)
      for (const c of claimed) this.unclaim(workspace, c.kind, c.value, session.id)
    }
  }

  /**
   * L5-aw1: a detection announced with no counts (the workspace scan listed nothing within its
   * budget) gets the inventory's physical lines and files of the source once the inventory has read
   * them, so the strip and the card never say "0 lines in 0 files" about a code base with code.
   */
  private countDetection(session: SessionLike, run: CampaignRun): void {
    if (this.campaigns.get(session.id) !== run) return
    const live = this.host.liveOf(session).detect
    const counted = run.record.detection
    if (live === null || live.kind === 'general' || counted === null || (live.files > 0 && live.lines > 0)) return
    if (counted.files <= 0 || (counted.files === live.files && counted.lines === live.lines)) return
    this.writeDetect(session, { ...live, files: counted.files, lines: counted.lines })
  }

  private writeDetect(session: SessionLike, detect: Detect): void {
    this.ownDetect.add(session.id)
    try { this.host.append(session, 'plugin:aidlc/detect', detect) } finally { this.ownDetect.delete(session.id) }
  }

  /**
   * R3-1: the inventory of a campaign that stopped there runs again ("Check again", "start
   * campaign"): the stop goes, the goal is held for the engine while it indexes, and the end of the
   * inventory opens the design approval or shows the stop that is still there.
   */
  private inventoryAgain(agent: AgentLike, run: CampaignRun): boolean {
    if (!run.retryInventory()) return false
    this.goalOf(agent.session.id).holdForEngine(agent, ENGINE_MESSAGES.indexing)
    this.changed(agent.session)
    void this.track(run.startInventory().then(() => this.afterInventory(agent, run)))
    return true
  }

  private afterInventory(agent: AgentLike, run: CampaignRun): void {
    // R3-2: the campaign was stopped, retired or handed to another window while the inventory ran:
    // no goal hold, no record after the stop record, no approval.
    if (this.disposed || this.campaigns.get(agent.session.id) !== run || run.stage === 'cancelled' || run.readOnly) return
    this.countDetection(agent.session, run)
    const goal = this.goalOf(agent.session.id)
    const stop = run.hostFields.stop
    if (stop !== null) {
      goal.holdForToolchain(agent, stop.message.slice(0, 200))
      this.appendRun(agent.session, { id: run.id, kind: run.runKind(), state: 'paused', phase: 'intake', goal: goal.view(agent)?.id ?? null, note: clip(`${STOP_LEAD}${stop.message}`, 400) })
      return
    }
    if (run.stage !== 'design') return
    this.appendRun(agent.session, { id: run.id, kind: run.runKind(), state: 'running', phase: 'design', goal: goal.view(agent)?.id ?? null, note: 'Inventory done; the campaign design is drafted' })
    // L5: the drafted design waits for the person at once. The indexing hold becomes the design gate,
    // so no root round runs (and nothing is ported or built) before the approval.
    if (this.designApprovalOpen(run)) this.openDesign(agent, run)
    else goal.release(agent)
    this.changed(agent.session)
  }

  /**
   * A read-only view becomes this session's campaign: only when no other live session or window
   * drives it any more (the person continues a forked or second-window campaign here).
   */
  private async takeOver(agent: AgentLike): Promise<CommandResult | null> {
    const session = agent.session
    const view = this.views.get(session.id)
    if (view === undefined) return null
    const workspace = this.host.rootOf(session)
    const id = view.run.id
    if (!this.claim(workspace, 'id', id, session.id)) return { kind: 'error', text: SECOND_WRITER_TEXT }
    let target: string | null = null
    try {
      if (!this.claim(workspace, 'target', view.run.record.targetRoot, session.id)) return { kind: 'error', text: SECOND_WRITER_TEXT }
      target = view.run.record.targetRoot
      if (await view.run.lockHolder() !== null) return { kind: 'error', text: SECOND_WRITER_TEXT }
      const open = await openCampaignOnDisk(this.deps.files, workspace, view.run.record.targetRoot, id)
      if (open !== null) return { kind: 'error', text: openElsewhereText(open.id, open.pair, view.run.record.targetRoot) }
      const loaded = await CampaignRun.load(session, workspace, id, this.campaignDeps(session), { recover: false, open: false })
      if (loaded === null) return { kind: 'error', text: 'The campaign folder could not be read.' }
      // R2-1: the forced take-over reads the approval from the records like a restart does.
      loaded.readOnly = true
      const change = await loaded.applyConsent(await this.consentFor(loaded, await this.readEvents(session.id)))
      // Fix 9: the agent was disposed while the campaign was read: nothing is taken over.
      if (!this.stillLive(session, agent)) return { kind: 'error', text: CLOSED_TEXT }
      loaded.readOnly = false
      await loaded.store.open()
      if (change.dirty) await loaded.persist()
      this.consentCards(session, loaded, change)
      await loaded.recoverAfterRestart()
      await loaded.takeLock()
      await loaded.noteSession(session.id)
      if (!this.stillLive(session, agent)) { await loaded.retire(); return { kind: 'error', text: CLOSED_TEXT } }
      this.views.delete(session.id)
      this.campaigns.set(session.id, loaded)
      this.endPhantomTags(session, loaded)
      if (!loaded.consentKnown) {
        this.consentTried.set(loaded.id, this.now())
        this.consentTries.delete(loaded.id)
        this.scheduleConsentRetry(session, loaded)
      }
      // A campaign stopped where it ran is started again here by the ordinary path; the take-over is
      // recorded first, so a reopened fork knows it drives the campaign now (R2-9).
      if (loaded.stage === 'cancelled' || loaded.stage === 'done') {
        if (loaded.stage === 'cancelled') this.appendRun(session, { id: loaded.id, kind: loaded.runKind(), state: 'cancelled', phase: null, goal: null, note: this.seal(loaded.id, TAKEOVER_NOTE) ?? TAKEOVER_NOTE })
        return null
      }
      this.appendRun(session, { id: loaded.id, kind: loaded.runKind(), state: 'running', phase: loaded.stage === 'running' ? 'implementation' : loaded.stage === 'integrating' ? 'validation' : 'design', goal: this.goalOf(session.id).view(agent)?.id ?? null, note: this.seal(loaded.id, TAKEOVER_NOTE) ?? TAKEOVER_NOTE })
      if (loaded.stage === 'running') {
        this.goalOf(session.id).ensure(agent)
        this.goalOf(session.id).holdForEngine(agent, ENGINE_MESSAGES.inFlight(0))
        loaded.restart(agent, true)
      } else if (this.designApprovalOpen(loaded)) {
        // L5: a design nobody approved yet waits for the person in the session that drives it now.
        this.openDesign(agent, loaded)
      }
      this.changed(session)
      return { kind: 'success', text: 'The campaign continues in this session.' }
    } finally {
      this.unclaim(workspace, 'id', id, session.id)
      if (target !== null) this.unclaim(workspace, 'target', target, session.id)
    }
  }


  /**
   * The campaign this session stopped, read back from disk (R3-1): after a reopen or a restart the
   * stopped campaign is not in memory (`load` skips a cancelled run, a disposed agent gives its
   * campaign back), and "start campaign" must continue it, with its inventory, approval and
   * evidence, not start a second one into the same folder. The approval and its terms come from
   * the session's records as at any load; the writer lock is taken by the restart that follows.
   * Null when the session has no stopped campaign on disk, or its folder is no longer a stopped one.
   */
  private async loadStopped(agent: AgentLike): Promise<{ run: CampaignRun; release: () => void } | null> {
    const session = agent.session
    const live = this.host.liveOf(session).run
    // R4-2: after a stop the ordinary run may be the newest record: the stopped campaign is then the
    // newest campaign record of the session's log, when that one is cancelled.
    const events0 = live !== null && isCampaignRunId(live.id) ? null : await this.readEvents(session.id)
    const id = live !== null && isCampaignRunId(live.id) ? (live.state === 'cancelled' ? live.id : null) : stoppedCampaignOf(events0)?.id ?? null
    if (id === null) return null
    const workspace = this.host.rootOf(session)
    if (!this.claim(workspace, 'id', id, session.id)) return null
    let target: string | null = null
    // R4-4: the id and target claims are held through the restart that follows (the caller releases
    // them once the restart took the writer lock), so two sessions never both restart one campaign.
    const release = (): void => {
      this.unclaim(workspace, 'id', id, session.id)
      if (target !== null) this.unclaim(workspace, 'target', target, session.id)
    }
    let kept = false
    this.starting.add(session.id)
    try {
      const loaded = await CampaignRun.load(session, workspace, id, this.campaignDeps(session), { recover: false, open: false })
      if (loaded === null || loaded.stage !== 'cancelled') return null
      if (!this.claim(workspace, 'target', loaded.record.targetRoot, session.id)) return null
      target = loaded.record.targetRoot
      loaded.readOnly = true
      const events = events0 ?? await this.readEvents(session.id)
      const change = await loaded.applyConsent(await this.consentFor(loaded, events))
      // Another live session or window took it meanwhile, or the agent is gone: nothing is installed.
      if (!this.stillLive(session, agent) || this.writerFor(workspace, loaded.id, null, session.id) !== null || await loaded.lockHolder() !== null) return null
      loaded.readOnly = false
      await loaded.store.open()
      if (change.dirty) await loaded.persist()
      this.consentCards(session, loaded, change)
      await loaded.recoverAfterRestart()
      await loaded.noteSession(session.id)
      if (!this.stillLive(session, agent)) { loaded.readOnly = true; loaded.detach(); return null }
      // A fork continues its original's stopped campaign: the take-over is recorded, so it stays the writer across reopens (R2-9).
      if (session.header.isSeeded === true && !this.owns(session, loaded, events)) {
        this.appendRun(session, { id: loaded.id, kind: loaded.runKind(), state: 'cancelled', phase: null, goal: null, note: this.seal(loaded.id, TAKEOVER_NOTE) ?? TAKEOVER_NOTE })
      }
      this.campaigns.set(session.id, loaded)
      if (!loaded.consentKnown) {
        this.consentTried.set(loaded.id, this.now())
        this.consentTries.delete(loaded.id)
        this.scheduleConsentRetry(session, loaded)
      }
      kept = true
      return { run: loaded, release }
    } finally {
      this.starting.delete(session.id)
      if (!kept) release()
    }
  }

  /** `/aidlc campaign on`, "start campaign": restart a stopped campaign, or start one from the detection. */
  async startByPerson(agent: AgentLike): Promise<CommandResult> {
    const session = agent.session
    if (this.host.isChild(session)) return { kind: 'error', text: "A campaign is started in the main session, not in an agent's session." }
    const taken = await this.takeOver(agent)
    if (taken !== null) return taken
    // R3-1: a campaign this session stopped is not in memory after a reopen or a restart (a load
    // skips cancelled runs): it is read back from disk and continued, never replaced by a new one.
    const inMemory = this.campaigns.get(session.id)
    const stopped = inMemory === undefined ? await this.loadStopped(agent) : null
    try {
      return await this.startFound(agent, inMemory ?? stopped?.run)
    } finally {
      stopped?.release()
    }
  }

  private async startFound(agent: AgentLike, run: CampaignRun | undefined): Promise<CommandResult> {
    const session = agent.session
    const live = this.host.liveOf(session)
    if (run !== undefined && run.stage !== 'cancelled') {
      if (run.hostFields.stop !== null) {
        if (run.hostFields.stop.code === 'provider') {
          await run.closeCircuit()
          return { kind: 'success', text: 'The engine tries the model provider again.' }
        }
        if ((run.hostFields.stop.code === 'setup' || run.hostFields.stop.code === 'agents') && run.stage === 'running' && await run.retryStop()) {
          this.goalOf(session.id).holdForEngine(agent, ENGINE_MESSAGES.inFlight(run.inFlight))
          return { kind: 'success', text: 'The engine checks again and goes on with the units.' }
        }
        if (run.hostFields.stop.code === 'integrity' || run.hostFields.stop.code === 'baseline') {
          const problem = await this.checkAgain(agent, run)
          return problem === null ? { kind: 'success', text: 'The campaign goes on.' } : { kind: 'error', text: problem }
        }
        // R3-1: a campaign stopped at the inventory reads the code base again.
        if (run.hostFields.stop.code === 'tier') {
          if (!this.inventoryAgain(agent, run)) return { kind: 'error', text: run.hostFields.stop.message }
          this.appendRun(session, { id: run.id, kind: run.runKind(), state: 'running', phase: 'intake', goal: this.goalOf(session.id).view(agent)?.id ?? null, note: 'The campaign inventory runs again' })
          return { kind: 'success', text: 'Cortex reads the code base again; the card shows the result.' }
        }
        await run.probe()
        if (run.record.toolchain?.ok === true && run.approved && run.plan !== null) {
          await this.beginUnits(agent, run)
          // The start may stop again (a project file that still lacks a module, R3-8).
          const still = run.hostFields.stop
          return still === null ? { kind: 'success', text: `The toolchain is there now; the engine ${unitWords(run.isRefactor).verbs} the units.` } : { kind: 'error', text: still.message }
        }
        return { kind: 'error', text: run.hostFields.stop.message }
      }
      return { kind: 'success', text: 'The campaign is already running.' }
    }
    if (run !== undefined) {
      // A stopped campaign comes back only when no other session or window writes into its target folder meanwhile.
      if (this.writerFor(run.workspace, run.id, run.record.targetRoot, session.id) !== null || await otherWindowWriter(this.deps.files, run.workspace, run.record.targetRoot, this.now()) !== null) {
        return { kind: 'error', text: SECOND_WRITER_TEXT }
      }
      // R2-3: another campaign opened into the same folder while this one was stopped.
      const open = await openCampaignOnDisk(this.deps.files, run.workspace, run.record.targetRoot, run.id)
      if (open !== null) return { kind: 'error', text: openElsewhereText(open.id, open.pair, run.record.targetRoot) }
      const stage = await run.restartAfterStop()
      this.personStops.delete(session.id)
      if (live.detect !== null) this.writeDetect(session, restartedDetect(live.detect, this.now()))
      const goal = this.goalOf(session.id)
      const ensured = goal.ensure(agent)
      // The stop paused the goal: it runs again (design, plan and integration rounds), held for the
      // engine while it indexes; a unit loop holds it again when it starts.
      goal.resumeByPerson(agent, stage === 'inventory', ENGINE_MESSAGES.indexing)
      this.appendRun(session, { id: run.id, kind: run.runKind(), state: 'running', phase: stage === 'inventory' ? 'intake' : stage === 'integrating' ? 'validation' : 'design', goal: ensured.ok ? ensured.view.id : null, note: 'Campaign started again' })
      if (stage === 'inventory') void this.track(run.startInventory().then(() => this.afterInventory(agent, run)))
      // L5: a design that was not approved before the stop waits for the person again.
      if (stage === 'design' && this.designApprovalOpen(run)) this.openDesign(agent, run)
      // Without a body yet the next body change runs the same check.
      const body = stage === 'running' ? this.host.body(session) : null
      if (body !== null) await this.bodyChanged(session, body)
      this.changed(session)
      return { kind: 'success', text: 'Campaign started again. The inventory and evidence so far are kept.' }
    }
    if (live.detect !== null && live.detect.kind !== 'general') {
      const started = await this.startFromDetect(agent, restartedDetect(live.detect, this.now()), false)
      return started === null && !this.activeCampaign(session.id) ? { kind: 'error', text: 'The campaign was not started; the card above says why.' } : { kind: 'success', text: 'Campaign started.' }
    }
    // L5: the session was only told about a possible campaign (the mention card): its words start it.
    const mention = this.mentions.get(session.id)
    if (mention !== undefined) {
      this.mentions.delete(session.id)
      await this.enter(agent, restartedDetect(mention, this.now()), true)
      return this.activeCampaign(session.id) ? { kind: 'success', text: 'Campaign started.' } : { kind: 'error', text: 'The campaign was not started; the card above says why.' }
    }
    return { kind: 'error', text: 'No campaign was detected in this session. Describe the translation or refactor you want, and AIDLC detects it.' }
  }

  /** `/aidlc campaign off`, "stop campaign", the pane's Stop campaign: cancelled, nothing deleted. */
  async stop(agent: AgentLike): Promise<CommandResult> {
    const session = agent.session
    if (this.host.isChild(session)) return { kind: 'error', text: "A campaign is stopped in the main session, not in an agent's session." }
    if (this.views.has(session.id)) return { kind: 'error', text: 'This session only shows the campaign; stop it in the session that runs it.' }
    const run = this.campaigns.get(session.id)
    const live = this.host.liveOf(session)
    if (run === undefined || run.stage === 'cancelled' || run.stage === 'done') {
      if (live.detect !== null && live.detect.kind !== 'general' && !live.detect.stopped) {
        this.writeDetect(session, stoppedDetect(live.detect))
        return { kind: 'success', text: 'Campaign stopped. Nothing was deleted. Say "start campaign" to resume.' }
      }
      return { kind: 'success', text: 'No campaign is running in this session.' }
    }
    // H1-01: the stop record carries the phase the campaign really was in. When the ordinary run
    // starts, the loop's own run record follows at once and names its phase.
    const phase = this.phaseOf(session, { id: run.id, kind: run.runKind(), state: 'running', phase: null, goal: null, note: null })
      ?? (run.stage === 'paused' ? 'implementation' : 'planning')
    await run.stop()
    this.revising.delete(run.id)
    this.planTurns.delete(run.id)
    const goal = this.goalOf(session.id)
    goal.reset()
    this.appendRun(session, { id: run.id, kind: run.runKind(), state: 'cancelled', phase, goal: goal.view(agent)?.id ?? null, note: STOPPED_NOTE, code: STOPPED_CODE })
    // L7-aw1, FINAL-DESIGN 9.8: the stopped card stands for the ordinary run while it starts.
    const stop = { id: run.id, at: new Date(this.now()).toISOString(), idle: false, refactor: run.isRefactor }
    this.personStops.set(session.id, stop)
    if (live.detect !== null && live.detect.kind !== 'general' && !live.detect.stopped) this.writeDetect(session, stoppedDetect(live.detect))
    // Pass 2 R4-1: the stopped object is not kept. "start campaign" reads the campaign back from disk,
    // so a fork that continued and stopped it meanwhile is never overwritten by a stale copy.
    await this.dropStopped(session, run)
    // The mockup's doStop: the port goes on as ordinary tasks ("Planning the port as ordinary tasks"):
    // the engine's hold or the campaign's own design gate is lifted and the loop starts its ordinary
    // run on the goal. Without that path, or when it starts nothing, the goal is paused (a pause the
    // round driver honours at once, stopping a live turn), so no round runs for a cancelled campaign.
    const ordinary = await this.continueOrdinary(agent, stop.refactor ? ORDINARY_WHY_REFACTOR : ORDINARY_WHY)
    if (!ordinary) {
      goal.pause(agent)
      // H1-01: nothing runs now, so neither the card nor the answer says the port goes on.
      stop.idle = true
    }
    this.changed(session)
    return { kind: 'success', text: ordinary ? 'Campaign stopped. Nothing was deleted. Say "start campaign" to resume.' : STOPPED_IDLE_TEXT }
  }

  /** The digest of the terms a session's campaign design approval covers now (H3-13, H4-7), or null when it is not this session's campaign's. */
  termsDigestOf(session: SessionLike, approvalId: string): string | null {
    const run = this.campaigns.get(session.id) ?? this.views.get(session.id)?.run
    return run === undefined || campaignApprovalId(run.id) !== approvalId ? null : termsDigest(run)
  }

  /** The loop's ordinary run after a stop (L7-aw1); false when there is no such path or it started nothing. */
  private async continueOrdinary(agent: AgentLike, why: string = ORDINARY_WHY, releaseHold = true): Promise<boolean> {
    const ordinary = this.deps.ordinary ?? null
    if (this.disposed || ordinary === null || !this.stillLive(agent.session, agent)) return false
    if (releaseHold) {
      const goal = this.goalOf(agent.session.id)
      const before = goal.view(agent)
      // A person's pause or a human gate of the loop stays as it is: the person resumes that run.
      if (before !== undefined && before.phase === 'blocked') {
        if (goal.designGated(agent)) goal.releaseDesignGate(agent)
        else goal.release(agent)
      }
    }
    try { return await ordinary(agent, why) } catch (error) {
      this.host.logger.warn(`campaign: the ordinary run did not start (${why}): ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  /**
   * A cancelled campaign leaves this host's memory (pass 2 R4-1): it writes nothing more and is
   * read back from disk by the next "start campaign". Its pending writes are awaited first.
   */
  private async dropStopped(session: SessionLike, run: CampaignRun): Promise<void> {
    await run.flushed().catch(() => undefined)
    if (this.campaigns.get(session.id) === run) this.campaigns.delete(session.id)
    run.readOnly = true
    run.detach()
    this.kitRetries.delete(run.id)
    this.kitRefused.delete(run.id)
    this.kitAskAt.delete(run.id)
    this.consentTried.delete(run.id)
    this.consentTries.delete(run.id)
    this.countLedgerWriters()
  }

  /** After a restart: a campaign this session's person stopped shows its stopped card again (L7-aw1). */
  private async noteStopFromLog(session: SessionLike): Promise<void> {
    const found = stoppedCampaignOf(await this.readEvents(session.id))
    if (found === null || !found.byPerson || session.header.isSeeded === true) return
    const live = this.host.liveOf(session).run
    if (live === null || live.id !== found.id || live.state !== 'cancelled') return
    // The cancelled campaign record is still the newest run record: no ordinary run went on after the stop (H1-01).
    // The run record of an in-place refactor has the kind "general" (`runKind()`), so the stop remembers the pair after a restart.
    this.personStops.set(session.id, { id: found.id, at: new Date(found.at ?? this.now()).toISOString(), idle: true, refactor: live.kind === 'general' })
    this.changed(session)
  }

  /** `/aidlc campaign offline | online`: the network choice of the design (B.4, owner decision 7). */
  async setNetwork(agent: AgentLike, choice: 'allow-listed' | 'offline-only'): Promise<CommandResult> {
    const run = this.campaigns.get(agent.session.id)
    if (run === undefined || run.stage === 'cancelled') return { kind: 'error', text: 'No campaign runs in this session.' }
    const result = await run.setNetwork(choice)
    return { kind: result.ok ? 'success' : 'error', text: result.message }
  }

  // ---- routes -----------------------------------------------------------------------------------------

  /**
   * POST /api/aidlc/campaign/stop { session }: the pane's "Stop campaign" (a person's click). It
   * shares the action routes' fence (A.5 item 7): same origin, a JSON body, a live root session.
   */
  async stopRoute(request: RouteRequest): Promise<Response> {
    const fenced = fence(request)
    if ('status' in fenced) return this.host.json(fenced.status, { ok: false, code: fenced.code, message: fenced.message })
    const agent = fenced
    const result = await this.stop(agent)
    if (result.kind === 'error') return this.host.json(409, { ok: false, code: 'refused', message: result.text })
    this.host.rebuild(agent.session)
    const body = this.host.body(agent.session)
    return this.host.json(200, { ok: true, rev: body?.rev ?? 0 })
  }

  /**
   * GET /api/aidlc/campaign/unit?session=&id=: one unit's evidence (lazy, FINAL-DESIGN 8.5). `id` is
   * the unit id or, for a wafer cell that carries no id in the snapshot, its decimal wafer index
   * (the pane's facts.ts `evidenceId`); `index=<n>` addresses a cell by index only.
   */
  unitRoute(request: RouteRequest): Response {
    const agent = request.agent
    if (agent === undefined) return this.host.json(404, { ok: false, code: NO_SESSION_CODE, message: 'The session is not open.' })
    const run = this.campaigns.get(agent.session.id) ?? this.views.get(agent.session.id)?.run
    const params = request.url.searchParams
    const id = params.get('id')
    const index = params.get('index')
    const unit = run === undefined ? undefined
      : id !== null ? run.unitByKey(id)
        : index !== null && INDEX_KEY.test(index) ? run.unitAt(Number(index)) : undefined
    if (run === undefined || unit === undefined) return this.host.json(404, { ok: false, code: 'no-unit', message: 'No such unit in this campaign.' })
    const record = run.evidence.get(unit.id) ?? { ...emptyEvidence(unit.id, unit.name, unit.module), sourceHash: unit.hash, sourceFiles: unit.files, targetFiles: run.targetsOf(unit) }
    // N11: with the outcome of the unit's null check (the contract's optional `null_check`).
    return this.host.json(200, toUnitEvidence(record, run.stateOf(unit.id), { nullCheck: true }))
  }

  /** The workspace path of a campaign file (for the reminder and the docs). */
  pathOf(session: SessionLike, rel: string): string { return join(this.host.rootOf(session), rel) }
}

/** The Integration and Audit gate modes and results of the body (N18), or null when the profile is not known. */
export function doneReviewOf(body: AidlcBody | null): NonNullable<Parameters<typeof campaignNow>[0]['review']> | null {
  const gates = body?.config?.gates
  if (gates === undefined || gates === null) return null
  const results = body?.health?.check?.gates ?? {}
  const gate = (key: 'integration' | 'audit'): { mode: 'hard' | 'soft' | 'off'; status: 'pass' | 'warn' | 'fail' | 'skip' | 'unknown' } | null => {
    const def = gates.find(g => g.key === key)
    if (def === undefined) return null
    const r = results[key]
    return { mode: def.state, status: r === 'PASS' ? 'pass' : r === 'WARN' ? 'warn' : r === 'FAIL' ? 'fail' : r === 'SKIP' ? 'skip' : 'unknown' }
  }
  const integration = gate('integration')
  const audit = gate('audit')
  return integration === null || audit === null ? null : { integration, audit }
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}
