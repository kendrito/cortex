/**
 * One campaign of one root session: the engine of MASTER-PLAN B (A07, pure) bound to the host.
 *
 * Stages: inventory (host, read-only; the indexer is code, so no model tokens are spent on it) ->
 * design (the orchestrator with the planner; the engine drafts the design and its Network section
 * into the campaign folder) -> the person approves the design through the kit's design gate (A11)
 * -> plan (the orchestrator writes one task per module) -> per-unit loop (engine-owned: role agents
 * started with `startActivation`, builds confined, ledger appended) -> integrating (the
 * orchestrator with the integrator) -> done (the run finishes through the loop, A11).
 *
 * Until the design is approved the campaign writes only under `.cortex/aidlc/campaigns/<id>/` and
 * never edits a source file; nothing that can download runs before approval (B.1, B.4).
 *
 * Evidence is measured by the engine, never taken from a model (F.3 item 5): the golden cases are
 * counted and both harnesses are run and compared by the engine; the carried suite runs against
 * code built from the target (the adapter's `testPlan`); a check that ran nothing never passes;
 * unsafe blocks and the mapping rules are counted against the budget; the golden folders, the
 * carried tests and the sources are hashed and re-checked (`integrity.ts`); G-VAL is checked at
 * integration and before done, and a parked unit is a failure in its module's JUnit file.
 *
 * The ledger (`units.jsonl`) is the durable truth, with one writer: the host lets one live session
 * drive a campaign (and a target folder), and `writer.lock` in the campaign folder covers a second
 * Cortex window on the same checkout. Restart: the fold is read again, units in a transient state
 * return to their last durable state, and the engine claims again without resuming the goal (B.4a).
 *
 * Approval and consent are never taken from the workspace (R2-1): `campaign.json` sits in a folder
 * a confined script can write, so after a load the design approval, its terms (thresholds, unsafe
 * budget, policy, network choice, target folder) and the pane's approval traces come from the
 * session's own run records (`applyConsent`); a record that disagrees is put back and the person is told.
 * Only records the host marked count (marks.ts, R3-1): a note text alone proves nothing.
 *
 * What no translator can fix is never charged to a unit (R3-3, R3-8, R3-9): a changed oracle, a
 * target project that does not build for a reason outside every unit, or role agents that cannot be
 * started without a shell stop the campaign with a problem card and Check again. A unit's
 * equivalence, review and escalation budgets are counted from the ledger, so they survive a restart,
 * a pause and every re-claim (P3R3-6). Done is the engine's own check of the final tree (N10, R3-5).
 */

import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import type { Campaign as CampaignBlock, CampaignStage, Detect, EvidenceLevel, UnitState } from '../../contract/index.js'
import type {
  CampaignDesign, CampaignRecord, CaseMismatch, CommandOutput, CommandSpec, Diagnostic, EvidenceRecord, Fold, GoldenCase, LadderOptions, LedgerEvent, NetworkChoice, NetworkPolicy,
  PairAdapter, PlanDraft, PlanUnit, Progress, SourceFile, SymbolIndex, ToolchainReport, UnitWorkers,
} from '../../campaign/index.js'
import {
  CASES_FILE, CampaignStore, HARNESS_BASE_ENV, HARNESS_EXTS, HARNESS_OUT_ENV, PARK_SETUP, TIER_LABELS, adapterFor, adapterForPair, afterOfflineFailure, applyEvent, buildCampaignBlock, buildIndex, buildOutputHint, buildPlan, buildSummary,
  casesText, fillExpected, harnessOutPath, harnessOutRel,
  campaignDir, compareCases, draftDesign, driveUnit, emptyEvidence, ensureCacheIgnore, evidenceLevel, fetchRecord, gvalCheck, harnessArgv, harnessLayout, harnessPromptLines, initialFold,
  inputsText, judgeBuild, junitFile, junitXml, liveVerified, missingPackage, newCampaignRecord, offlineEvidence, parseCases, primaryTier, readCampaignRecord, readEvent, readEvidence, readyTargets, recover,
  renderDesign, sha256, shortHash, staleEvents, startProgress, toleranceOf, TRANSIENT, DURABLE, canMove, etaMinutes, tierAccepted, langOf, waferOrder,
} from '../../campaign/index.js'
import type { AdapterId, NullCheck } from '../../campaign/index.js'
import { DEFAULT_BUDGET, STATIC_CHECKS_INPUT, SUITE_INPUT, collisionProblem, isEquivalenceFailure, pythonCommand } from '../../campaign/index.js'
import type { AidlcRecords } from '../../contract/index.js'
import { CAMPAIGN_RUN_PREFIX } from '../../contract/index.js'
import type { AgentLike, AidlcHost, SessionLike } from '../internal.js'
import { clip, textOf } from '../internal.js'
import type { CampaignFiles } from './files.js'
import { copyInside, removeFileInside, removeInside, retryBusy, writeInside } from './files.js'
import { CAPACITY_CODES, CAPACITY_RETRY_MS, CIRCUIT, CONTENT_RETRY_MS, HOST_FAULT_LEAD, SUITE_SANDBOX_TEXT, CampaignStop, CapacityFailure, ContentFailure, ProviderFailure, PROVIDER_BACKOFF_MS, PROVIDER_TEXT, SUBAGENT_POOL, TransientFailure, backoffFor, failureKind, resultFailure } from './failures.js'
import type { CampaignGoal } from './goal.js'
import { ENGINE_MESSAGES } from './goal.js'
import type { Integrity, SourceSeen, StaticFigures } from './integrity.js'
import {
  MAX_TEST_FILES, RUNNER_CONFIG, emptyIntegrity, filesUnder, harnessProblem, hashTree, inRunnerOutput, inTestFolder, isTestDefinition, namesFile,
  readIntegrity, runnerConfigFiles, runnerConfigHash, staticFigures, staticVerdict, textHash,
} from './integrity.js'
import { MARK_ROOM } from './marks.js'
import type { ActivationLike, ActivationResultLike, SubagentsPort } from './ports.js'
import { errorCode, noEndPeriod, plural, unitWords } from './ports.js'
import type { CampaignRole, ScopeContext } from './roles.js'
import { ROLE_TABLE, SCHEMAS, insideWorkspace, isCampaignRole, roleToolFilter, unitDirOf } from './roles.js'
import type { BuildLock, ConfinedRunner, RunResult } from './spawn.js'
import { NOT_FOUND_TAIL, TargetMutex, campaignsFolder } from './spawn.js'
import { missingTargetText, probeToolchain } from './toolchain.js'

/** Where each adapter's target lives, relative to the workspace (in place for js->ts and refactors). */
export const TARGET_ROOTS: Readonly<Record<AdapterId, string>> = { 'cpp->rust': 'rust', 'py->go': 'go', 'js->ts': '.', 'refactor:in-place': '.' }
/** Source files read for one inventory. */
export const MAX_SOURCE_FILES = 20_000
/** A role agent whose work fails this many times in a row parks its unit (P3-6: content failures only). */
export const AGENT_FAILURE_LIMIT = 3
/** Reviewer runs of one review step while the answer is a rejection that names no defect (R3-13). */
export const EMPTY_REVIEW_TRIES = 3
/** Parked units that trigger a decision round (B.4a). */
export const PARKED_BATCH = 10
/** A golden harness run (source or target) of one unit. */
export const HARNESS_DEADLINE_MS = 5 * 60_000
/** The campaign folder's writer lock (one ledger writer across Cortex windows on one checkout). */
export const WRITER_LOCK = 'writer.lock'
/** The writer refreshes its lock's `at` this often while it writes the campaign. */
const LOCK_HEARTBEAT_MS = 60_000
/**
 * A lock whose `at` is older than this is stale whatever its pid says: after a crash Windows often
 * gives the old pid to an unrelated process, so a live pid alone proves nothing.
 */
export const LOCK_STALE_MS = 180_000
/** Waiting this long for an agent slot with no role agent running shows the "No agent slot is free" card (P3R2-5). */
export const SLOT_WAIT_CARD_MS = 5 * 60_000
/** With units left, no role agent, no build or test in flight and no ledger event for this long, the unit loop is shown as not advancing (L6). */
export const STALL_CARD_MS = SLOT_WAIT_CARD_MS
/** Retries of a carried-suite baseline run that could not start (infrastructure), R2-7; after the last the campaign stops with a card. */
const BASELINE_RETRY_MS: readonly number[] = [5_000, 30_000, 120_000]
/**
 * The note of the run record that records the design approval; its terms follow in brackets (R2-1).
 * Machine-read from stored run records by its exact text: stored sessions depend on these words.
 * Add a new note, never reword this one (pinned in test/campaign-host/notes-frozen.test.ts).
 */
export const APPROVED_NOTE = 'Campaign design approved'

/**
 * Why a campaign stopped short: the inventory tier, a missing toolchain, no agents, the provider
 * failing, the approved checks changed outside Cortex (`integrity`, R2-1, R3-3), the carried suite that
 * could not be measured on the untranslated code (`baseline`, R2-7), or a target project that does
 * not build for a reason outside every unit (`setup`, R3-8).
 */
export type StopCode = 'tier' | 'toolchain' | 'agents' | 'provider' | 'integrity' | 'baseline' | 'setup'

/** The longest run record note the contract takes (RECORD_CAPS.note). */
const NOTE_MAX = 400
/** The longest text of a note the host marks (the mark is added after it, marks.ts). */
const MARKED_MAX = NOTE_MAX - MARK_ROOM
/**
 * The note of the run record that records a network choice narrowed to offline only after the approval (R3-4).
 * Machine-read from stored run records by its exact text: never reword it (notes-frozen.test.ts).
 */
export const NETWORK_NOTE = 'Campaign network narrowed to offline only'
/** The lead of the card when planned source files changed after the approval (pass 5 R4-6). */
export const SOURCE_CHANGED_LEAD = 'The source changed after the design was approved:'
/**
 * Pass 1 R4-3: the person's choice of the registries before the approval, in the session's records too.
 * Machine-read from stored run records by its exact text: never reword it (notes-frozen.test.ts).
 */
export const NETWORK_OPEN_NOTE = 'Campaign network set to allow listed'
/** The problem card of a role agent the host refused at its start (no model request was made). */
export function startRefusedText(display: string, code: string | null, message: string): string {
  return clip(`Cortex could not start the ${display.toLowerCase()}${code === null ? '' : ` (${code})`}: ${noEndPeriod(message)}. No model was asked and no unit was translated, attempted or parked. Check again once Cortex is updated.`, 400)
}
/** The lead of a unit parked by the engine after its attempt limit (a model or work failure). */
export const PARK_LIMIT_LEAD = 'Needs a person or a stronger model:'
/** The lead of a unit parked because a dependency is parked (pass 5 R4-10): no agent, no attempt. */
export const WAITS_LEAD = 'Waits for'
/** The lead of the stop when every unit parked at its attempt limit and none was verified (L5-aw1). */
export const NOTHING_VERIFIED_LEAD = 'No unit was verified:'
export const AGENT_TOOLS_TEXT = 'The file tools of this session could not be confirmed, so a campaign agent cannot be started with the read and write tools alone and without a shell. No unit is translated. Reopen the session, then check again.'

/** The stop message of a campaign whose carried tests or runner configuration changed in the workspace (R3-3). */
export function oracleHeldText(problem: string): string {
  return clip(`The checks this campaign was approved with changed: ${noEndPeriod(problem)}. No unit is translated, checked or failed for it. Restore them and check again, or stop the campaign.`, 400)
}

/** The fewest golden cases a capture is asked for (pass 5 R4-11 a); the reviewer judges coverage. */
export const MIN_GOLDEN_CASES = 3
/** Verified or integrated units failed again this often are parked (P3R4-2: no translation for ever). */
export const RETURN_LIMIT = 3
/** The lead of a unit parked after RETURN_LIMIT returns from verified. */
export const RETURN_PARK_LEAD = 'Parked: the checks after verification failed this unit'

/** A unit's budgets as the ledger counts them since its last capture (P3R3-6). */
export interface UnitBudget { eqFailures: number; rejects: number; escalated: number }

/**
 * Count one applied ledger event into the budgets (P3R3-6): an equivalence failure, a review
 * rejection and an escalation are the reducer's own transitions (`campaign/loop.ts`); a capture, a
 * stale mark and a parked unit queued again start the unit afresh. An engine return to a durable
 * state is none of these.
 */
export function countBudget(budgets: Map<string, UnitBudget>, e: LedgerEvent, returns?: Map<string, number>): void {
  if ((e.from === 'queued' && e.to === 'captured') || e.to === 'stale' || (e.from === 'parked' && e.to === 'queued')) { budgets.delete(e.unit); returns?.delete(e.unit); return }
  // P3R4-2: a verified or integrated unit the engine fails again (the final check, a shared-file
  // re-check) is counted too; the third such return parks it (`RETURN_LIMIT`).
  if ((e.from === 'verified' || e.from === 'integrated') && e.to === 'failed' && returns !== undefined) returns.set(e.unit, (returns.get(e.unit) ?? 0) + 1)
  const note = e.note ?? ''
  const kind = e.from === 'equivalence' && (e.to === 'failed' || e.to === 'parked') && isEquivalenceFailure(note) ? 'eqFailures'
    : e.from === 'reviewing' && (e.to === 'translating' || e.to === 'parked') && note.startsWith('Review:') ? 'rejects'
      : e.from === 'compiling' && e.to === 'compiling' && note.startsWith('Escalated') ? 'escalated' : null
  if (kind === null) return
  const b = budgets.get(e.unit) ?? { eqFailures: 0, rejects: 0, escalated: 0 }
  budgets.set(e.unit, { ...b, [kind]: b[kind] + 1 })
}

const normPath = (path: string): string => path.replace(/\\/gu, '/').replace(/^\.\/?/u, '').replace(/\/+$/u, '')
/** Does folder `outer` hold `inner` (or are they the same)? The workspace root ('.' or '') holds everything. */
export function pathHolds(outer: string, inner: string): boolean {
  const a = normPath(outer).toLowerCase()
  const b = normPath(inner).toLowerCase()
  return a === '' || a === b || b.startsWith(`${a}/`)
}

/**
 * Do two campaigns of one workspace collide (R3-4)? Their target folders overlap (one holds the
 * other), or the target of one holds a source root of the other (an in-place campaign with target
 * '.' rewrites the sources another campaign hashed). Two separate target folders beside each other
 * (rust/ and go/) do not collide.
 */
export function campaignsCollide(a: { targetRoot: string; roots: readonly string[] }, b: { targetRoot: string; roots: readonly string[] }): boolean {
  if (pathHolds(a.targetRoot, b.targetRoot) || pathHolds(b.targetRoot, a.targetRoot)) return true
  return b.roots.some(root => pathHolds(a.targetRoot, root)) || a.roots.some(root => pathHolds(b.targetRoot, root))
}

/** A value a stub returns without running anything: zero, false, null, an empty text, list or object (R3-12 c). */
function isDefaultValue(value: unknown): boolean {
  if (value === null || value === undefined || value === 0 || value === false || value === '') return true
  if (typeof value === 'bigint') return value === BigInt(0)
  if (Array.isArray(value)) return value.length === 0
  return typeof value === 'object' && Object.keys(value as object).length === 0
}

/** The path key of a file in the code sets: forward slashes, no leading `./`, case folded on Windows. */
function fileKey(path: string): string {
  const k = path.replace(/\\/gu, '/').replace(/^\.\//u, '')
  return process.platform === 'win32' ? k.toLowerCase() : k
}

/** One hash of what a unit was last captured against: its definitions, or its files when it has none (a file unit, R3-7). */
function seenHash(seen: SourceSeen): string {
  const entries = Object.keys(seen.defs).length > 0 ? Object.entries(seen.defs) : Object.entries(seen.files)
  return sha256(entries.sort().map(([k, v]) => `${k}=${v}`).join('\n'))
}

/**
 * What the person approved with the design (R2-1): kept in the approval run record of the session,
 * which no agent or script can write, and put back over `campaign.json` after every load. `adapter`
 * and `roots` (or `rootsHash` when the roots do not fit a record) and the digest of the recorded
 * oracle (`oracle`) are in every newer note; an older note without them does not enforce them.
 */
export interface ApprovalTerms {
  floor: EvidenceLevel
  share: number
  unjustifiedUnsafe: number
  lintWarnings: number
  unsafeBudget: number
  policy: 'exact' | 'intent'
  network: NetworkChoice
  targetRoot: string
  adapter?: AdapterId
  roots?: string[]
  rootsHash?: string
  /** Digest of the carried tests, inline tests and runner configuration recorded at the approval (null: none recorded yet). */
  oracle?: string | null
}

/** The approval and the pane traces of one campaign as the session's own records hold them (R2-1). */
export interface Consent {
  approved: boolean
  approvedAt: string | null
  terms: ApprovalTerms | null
  paneApprovals: { task: number; at: string }[]
  /** The newest oracle digest the records hold (approval note or checks record); undefined: none. */
  oracle?: string | null
  /**
   * The digest the records held before the newest one (undefined: the newest is the only one). A
   * checks record is appended before `integrity.json` is written, so a disk digest equal to this
   * one is a write a crash cut short when the workspace gives the newest digest again.
   */
  oraclePrevious?: string | null
  /** The newest suite baseline the records hold; undefined: none. */
  suite?: { passed: number; failed: number }
  /** The newest run record of the campaign is A11's finished record; undefined: no run record. */
  finished?: boolean
  /** That finished record (or one of the finished records after the last other state) is the kit waiver. */
  waived?: boolean
  /** The records hold a network choice narrowed to offline only after the approval (R3-4). */
  offline?: boolean
  /** The time of the newest host mark accepted in the records (the host's next mark is later than it). */
  markAt?: number
}

/** What `applyConsent` put back (`corrected`) and what it holds the campaign for (`held`), each a phrase or null. */
export interface ConsentChange {
  corrected: string | null
  held: string | null
  /** Something in the record or the integrity record changed in memory: a writer saves both (`persist`). */
  dirty: boolean
}

/** The terms of a record as they stand. */
export function termsOf(record: CampaignRecord): ApprovalTerms {
  const t = record.thresholds
  return {
    floor: t.floor, share: t.share, unjustifiedUnsafe: t.unjustifiedUnsafe, lintWarnings: t.lintWarnings,
    unsafeBudget: record.unsafeBudget, policy: record.policy, network: record.design.network, targetRoot: record.targetRoot,
    adapter: record.adapter, roots: [...record.roots],
  }
}

/**
 * The first `length` hex digits of a text's sha256. The campaign `sha256` helper returns
 * `sha256:<hex>`, so the prefix is dropped before clipping (a clipped prefixed hash can never match
 * the bare-hex digests the run record notes carry).
 */
export function hexDigest(text: string, length = 32): string {
  return sha256(text).replace(/^sha256:/u, '').slice(0, length)
}

/** A short digest of the source roots (stands for them in a note they do not fit): 32 hex digits. */
export function rootsHash(roots: readonly string[]): string {
  return hexDigest(JSON.stringify(roots))
}

/**
 * H3-13, H4-7: a digest of the terms the design approval card shows and the approval records (the
 * thresholds, the unsafe budget, the policy, the network choice, the target folder, the pair and the
 * source folders). The loop adds it to the fingerprint of the campaign design approval, so a
 * campaign record rewritten while the card is open retires the nonce of the card.
 */
export function termsDigest(run: { record: CampaignRecord }): string {
  return hexDigest(JSON.stringify(termsOf(run.record)))
}

/** The note of the approval run record: the fixed words, then the approved terms and the oracle digest as JSON. */
export function approvalNote(record: CampaignRecord, oracle: string | null = null): string {
  const terms = { ...termsOf(record), oracle }
  const note = `${APPROVED_NOTE} (terms ${JSON.stringify(terms)})`
  if (note.length <= MARKED_MAX) return note
  const { roots, ...rest } = terms
  return `${APPROVED_NOTE} (terms ${JSON.stringify({ ...rest, rootsHash: rootsHash(roots ?? []) })})`
}

const LEVELS: readonly EvidenceLevel[] = ['differential+fuzz', 'differential', 'tests-only', 'static', 'parked']
const ADAPTER_IDS: readonly AdapterId[] = ['cpp->rust', 'py->go', 'js->ts', 'refactor:in-place']
const DIGEST = /^[0-9a-f]{32}$/u

/** The terms in an approval note, or null (an older note without terms, or not an approval note). */
export function termsOfNote(note: string | null): ApprovalTerms | null {
  const m = note === null ? null : /^Campaign design approved \(terms (\{.*\})\)$/u.exec(note)
  if (m === null) return null
  let raw: unknown
  try { raw = JSON.parse(m[1]!) } catch { return null }
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  const floor = LEVELS.find(l => l === r.floor)
  const share = num(r.share)
  const unjustified = num(r.unjustifiedUnsafe)
  const lint = num(r.lintWarnings)
  const budget = num(r.unsafeBudget)
  if (floor === undefined || share === null || unjustified === null || lint === null || budget === null || typeof r.targetRoot !== 'string') return null
  const adapter = ADAPTER_IDS.find(a => a === r.adapter)
  const roots = Array.isArray(r.roots) && r.roots.every(x => typeof x === 'string') ? r.roots as string[] : undefined
  return {
    floor, share, unjustifiedUnsafe: unjustified, lintWarnings: lint, unsafeBudget: Math.floor(budget),
    policy: r.policy === 'intent' ? 'intent' : 'exact', network: r.network === 'offline-only' ? 'offline-only' : 'allow-listed', targetRoot: r.targetRoot,
    ...adapter === undefined ? {} : { adapter },
    ...roots === undefined ? {} : { roots: [...roots] },
    ...typeof r.rootsHash === 'string' ? { rootsHash: r.rootsHash } : {},
    ...r.oracle === null || (typeof r.oracle === 'string' && DIGEST.test(r.oracle)) ? { oracle: r.oracle as string | null } : {},
  }
}

/** Is this run record note the approval of a campaign design (with or without terms)? */
export const isApprovalNote = (note: string | null): boolean => note === APPROVED_NOTE || (note !== null && note.startsWith(`${APPROVED_NOTE} (terms `))

/** The fixed words of the run record that records the oracle when it is recorded after the approval note (startUnits, scaffold). */
export const ORACLE_NOTE = 'Campaign checks recorded'
/** The fixed words of the run record that records the carried suite measured on the untranslated code (R2-4, R2-7). */
export const SUITE_NOTE = 'Campaign test baseline measured'

export const oracleNote = (digest: string | null): string => `${ORACLE_NOTE} (oracle ${digest ?? 'none'})`
export const suiteNote = (suite: { passed: number; failed: number }): string => `${SUITE_NOTE} (passed ${String(suite.passed)}, failed ${String(suite.failed)})`

/** The oracle digest an oracle record names; undefined for any other note. */
export function oracleOfNote(note: string | null): string | null | undefined {
  const m = note === null ? null : /^Campaign checks recorded \(oracle ([0-9a-f]{32}|none)\)$/u.exec(note)
  if (m === null) return undefined
  return m[1] === 'none' ? null : m[1]!
}

/** The suite baseline a baseline record names, or null for any other note. */
export function suiteOfNote(note: string | null): { passed: number; failed: number } | null {
  const m = note === null ? null : /^Campaign test baseline measured \(passed (\d{1,9}), failed (\d{1,9})\)$/u.exec(note)
  return m === null ? null : { passed: Number(m[1]), failed: Number(m[2]) }
}

/** Keys in a fixed order, so a digest does not depend on insertion order. */
function canonical(value: Record<string, unknown> | null): Array<[string, unknown]> | null {
  return value === null ? null : Object.keys(value).sort().map(key => [key, value[key]])
}

/**
 * The digest of the recorded oracle (carried test hashes, inline test texts, runner configuration
 * hashes), or null while none is recorded (R2-1). The suite baseline has its own record.
 */
export function oracleDigest(integrity: Pick<Integrity, 'tests' | 'inline' | 'config' | 'partial'>): string | null {
  if (integrity.tests === null && integrity.inline === null && integrity.config === null) return null
  // A partial list is part of what was recorded (a record on disk cannot switch the added-file check off).
  const parts = [canonical(integrity.tests), canonical(integrity.inline), canonical(integrity.config)]
  return hexDigest(JSON.stringify(integrity.partial === true ? [...parts, 'partial'] : parts))
}

/** The card of a campaign whose test folders hold more than the oracle records, said once at the approval. */
export const ORACLE_PARTIAL_TEXT = 'This workspace has more files under its test folders than a campaign records, or its file list was cut short. Every recorded test file and test runner configuration file is still checked for changes; a test file or a test runner configuration file added later is not noticed.'

/** The problem stop of a campaign whose approved checks differ from the session's records (R2-1). */
export function heldText(what: string): string {
  return clip(`The approved checks of this campaign differ from what this session recorded (${what}). No unit is translated or checked until they are as approved again: restore them and check again, or stop the campaign.`, 400)
}

/** Same terms (the fields the person approved; adapter and roots only when both sides name them). */
function sameTerms(a: ApprovalTerms, b: ApprovalTerms): boolean {
  const key = (t: ApprovalTerms): string => JSON.stringify([t.floor, t.share, t.unjustifiedUnsafe, t.lintWarnings, t.unsafeBudget, t.policy, t.network, t.targetRoot, t.adapter ?? null, t.roots ?? null])
  return key(a) === key(b)
}

/**
 * The file count of the campaign block (L6-aw1): once the plan has body units, the distinct source
 * files of those units, the same set `loc.total` sums the lines over, so "N lines to translate in M
 * files, K units" is one measure. The detection card counts every source file it scanned (tests and
 * files the plan leaves out included) and names that itself. Before a plan: `fallback` (the
 * inventory or detection count, "Reading M files read-only").
 */
/**
 * L5-aw1: a detection with no counts (the workspace scan listed no source file within its budget)
 * takes the inventory's physical lines and files of the source; a detection with counts is kept.
 */
export function countedDetection(detect: Detect | null, summary: { files: number; lines: number } | null): Detect | null {
  if (detect === null || summary === null || summary.files <= 0 || (detect.files > 0 && detect.lines > 0)) return detect
  return { ...detect, files: summary.files, lines: summary.lines }
}

export function blockFileCount(plan: PlanDraft | null, fallback: number): number {
  if (plan === null) return fallback
  const files = new Set<string>()
  for (const unit of plan.units) if (unit.kind === 'body') for (const file of unit.files) files.add(file)
  return files.size === 0 ? fallback : files.size
}

/** The campaign id a session gives a detection (`CampaignRun.fresh`); a fork never gives its original's id. */
export function campaignIdFor(sessionId: string, detectAt: string, adapter: AdapterId): string {
  return `${CAMPAIGN_RUN_PREFIX}${shortHash(`${sessionId}:${detectAt}:${adapter}`)}`
}

/** The campaign's own fields in `campaign.json`, beside A07's record. */
export interface HostFields {
  /** When the design document was drafted (an approval must be sealed after it). */
  designDraftedAt: string | null
  /** Modules whose close-out decision round was asked for. */
  closed: string[]
  /** Parked units already reported in a decision round. */
  parkedReported: number
  /** Why the campaign stopped short (tier not accepted, toolchain missing, no agents, the provider failing), or null. */
  stop: { code: StopCode; message: string } | null
  /** Campaign-level fetches (the dependency install), B.4 evidence. */
  network: { registry: string; command: string; at: string }[]
  /** The person stopped the campaign. */
  stopped: boolean
  /** The newest whole-target build and the target tree it built (integration needs a passing one of the current tree, R2-5). */
  lastWholeBuild: { ok: boolean; at: string; tree?: string | null } | null
  /** The newest run of the carried tests (`campaign_run test`) and the target tree it ran on (test-suite pairs need a passing one of the current tree). */
  lastWholeTest: { ok: boolean; at: string; tree?: string | null } | null
  /** The newest whole-program differential run by the engine (golden adapters; integration needs a passing one). */
  lastWholeDifferential: { ok: boolean; at: string; failed: string[] } | null
  /** The carried suite's figures, measured once per run (the "tests carried" tile), or null. */
  suite: { passed: number; failed: number; at: string } | null
  /** The newest G-VAL check (B.6): at integration and before done. */
  gval: { pass: boolean; findings: string[]; share: number; at: string } | null
  /** Design approvals of the campaign's design task the pane recorded (A11's trace run record). */
  paneApprovals: { task: number; at: string }[]
  /** Figures the engine has measured at least once (until then the pane must not show them as 0). */
  measured: { unsafe: boolean; lint: boolean }
  /** The project files of the target the pair needs (the manifest, the crate root, the compiler configuration), workspace-relative: part of the target tree hash. */
  projectFiles: string[]
  /**
   * The sessions that wrote this campaign, oldest first (its own, then each take-over): their run
   * records are read for the approval (R2-1). Only records naming this campaign id count, so a
   * changed list can hide an approval but never make one.
   */
  sessions: string[]
  /** Units whose source changed after the design approval (pass 5 R4-6: one card each time, a report.md line). */
  staleAfterApproval: number
  /** Per unit, whether the check that the target harness runs the translated code ran (pass 5 R4-5). */
  nullChecks: Record<string, NullCheck>
  /**
   * Units parked through `campaign_unit` (the orchestrator, a person or an agent decided it), while
   * they stay parked. Every other park is the engine's or the unit loop's (r5 review item 1).
   */
  chosenParks: string[]
}

/** The outcome of a unit's check that its target harness runs the translated code (pass 5 R4-5): A07's type. */
export type { NullCheck }
export type HostRecord = CampaignRecord & { host?: Partial<HostFields> }

const DEFAULT_HOST: HostFields = {
  designDraftedAt: null, closed: [], parkedReported: 0, stop: null, network: [], stopped: false, lastWholeBuild: null, staleAfterApproval: 0, nullChecks: {}, chosenParks: [],
  lastWholeTest: null, lastWholeDifferential: null, suite: null, gval: null, paneApprovals: [], measured: { unsafe: false, lint: false }, projectFiles: [], sessions: [],
}

/** A role agent the engine started. */
export interface RoleWorker { agentId: string; role: CampaignRole; unit: string; module: string; startedAt: number; runs: { ok: boolean; at: number }[] }

/** A role agent's result with the id of the agent that produced it. */
export type RoleResult = ActivationResultLike & { agentId: string }

/** One `campaign_run` of a unit (kept for the evidence trail; never evidence of a match). */
export interface HarnessRun { ok: boolean; at: number; agentId: string; command: 'test' | 'harness' }

/** One run of the carried suite against the target. */
export interface SuiteResult {
  ok: boolean; counts: { passed: number; failed: number }; problem: string | null; out: RunResult | null
  /** N1: no test ran because the sandbox refused the child processes of the test runner (`suiteSandboxProblem`). */
  sandbox?: boolean
}

/** Node's message of a refused child process start, with or without the program in it. */
export const SPAWN_EPERM = /\bspawn(?:Sync)?(?: .{1,400}?)? EPERM\b/u

export { SUITE_SANDBOX_TEXT }

/** The stop text when the carried tests fail on the untranslated code: nothing can be verified against them. */
export function suiteFailsText(counts: { passed: number; failed: number }): string {
  return counts.passed + counts.failed === 0
    ? 'The carried tests ran, but no test result could be read from their output on the untranslated code. Cortex reads the summaries of node --test, Jest, Vitest, Mocha, AVA, Jasmine, pytest, cargo test and go test. No unit is translated before the count is known. Make the test command print one of those summaries, then check again.'
    : `The carried tests already fail on the untranslated code (${counts.failed.toLocaleString('en-US')} of ${(counts.passed + counts.failed).toLocaleString('en-US')}). No unit can be verified until they pass, so no unit is translated. Fix them, then check again.`
}

/**
 * N1: is a failed suite run the sandbox refusing the runner's child processes? Only when no test
 * passed and the output carries Node's spawn EPERM: a run with passing tests and one test that
 * spawns a child is that test's failure, not the sandbox's verdict on the whole suite.
 */
export function suiteSandboxProblem(out: { ok: boolean; counts: { passed: number }; stdout: string; stderr: string }): string | null {
  if (out.ok || out.counts.passed !== 0) return null
  return SPAWN_EPERM.test(out.stderr) || SPAWN_EPERM.test(out.stdout) ? SUITE_SANDBOX_TEXT : null
}

/** One engine-run golden comparison of a unit. */
export interface GoldenResult { ok: boolean; matched: number; total: number; mismatch: CaseMismatch | null; transient: string | null }

/** What the host lends a campaign. */
export interface CampaignDeps {
  host: AidlcHost
  goal: CampaignGoal
  subagents: SubagentsPort | null
  runner: ConfinedRunner
  lock: BuildLock
  files: CampaignFiles
  now: () => number
  /** Indexer options (the suites force the outline tiers). */
  ladder?: LadderOptions
  /** Does a tool of this name exist for the parent (toolFilter names must exist)? */
  toolExists?: (agent: AgentLike, name: string) => boolean
  /** Coalesced body rebuild of the session. */
  changed: () => void
  /** A decision round or a stage change the host turns into a reminder line. */
  logger: { warn(message: string): void }
  /** Calls `fn` after `ms` and returns a cancel (the suites fire at once). */
  timer?: (fn: () => void, ms: number) => () => void
  /**
   * The timer of a role agent's deadline (H3-3; default an unref'd timeout). Its own port, because
   * the suites' `timer` fires at once: a deadline must fire only when its time has really passed.
   */
  deadline?: (fn: () => void, ms: number) => () => void
  /** Calls `fn` every `ms` and returns a cancel (the writer lock's heartbeat; default an unref'd interval). */
  every?: (fn: () => void, ms: number) => () => void
  /** Appends a run record of the campaign's own (the host marks it, so its echo is not a person's action). */
  appendRun?: (data: AidlcRecords['plugin:aidlc/run']) => void
  /** A role agent was started and tagged (the host remembers it as this process's own worker, H1-03). */
  workerStarted?: (agentId: string) => void
  /**
   * The note with the host mark for this campaign (marks.ts, R3-1), or null when it cannot be
   * signed. The notes a load reads back (oracle digest, suite baseline, narrowed network) carry it.
   */
  mark?: (runId: string, note: string) => string | null
  /**
   * Another live Cortex process took this campaign's writer lock while this run wrote it (this
   * one was stale to it). The run is already read-only and detached; the host shows it as a view.
   */
  onLockLost?: (run: CampaignRun, holder: LockHolder) => void
}

const iso = (ms: number): string => new Date(ms).toISOString()

/** A wafer index as the unit route takes it: a plain decimal (no sign, no exponent, no blanks). */
export const INDEX_KEY = /^(?:0|[1-9]\d{0,8})$/u

/** Plan-derived lookups of a run; `wafer` (body units in wafer order) is built on first use. */
interface PlanLookups {
  plan: PlanDraft
  byId: Map<string, PlanUnit>
  order: PlanUnit[]
  targets: Map<string, string[]>
  wafer: PlanUnit[] | null
}

/** The stage word of the campaign block (FINAL-DESIGN 8.1, mockup STAGE_WORD). */
export const STAGE_WORD: Readonly<Record<CampaignStage, string>> = {
  inventory: 'Inventory', design: 'Design', running: 'Translating', integrating: 'Integrating', done: 'Verified', cancelled: 'Stopped', paused: 'Paused',
}

/**
 * H3-3: the longest one role agent may work on its unit. A role agent that keeps calling tools, or a
 * provider stream that never ends, would otherwise hold its unit (and, where units share a target
 * file, the whole module) for ever with no card. At the deadline the agent is disposed and the
 * attempt counts as failed work, so the third parks the unit with the reason.
 */
export const ROLE_DEADLINE_MS: Readonly<Record<CampaignRole, number>> = {
  'campaign-indexer': 10 * 60_000,
  'campaign-planner': 10 * 60_000,
  'campaign-test-author': 20 * 60_000,
  'campaign-translator': 20 * 60_000,
  'campaign-verifier': 10 * 60_000,
  'campaign-reviewer': 10 * 60_000,
  'campaign-integrator': 20 * 60_000,
}

/** How many host faults in a row (a file the computer holds busy, an error of Cortex itself) one unit rides out before the campaign stops with a card (H3-5). */
export const HOST_FAULT_LIMIT = 3

/** Thrown inside a unit's workers to stop it at a step boundary. */
export class Halted extends Error {}

/** Thrown inside `runRole` when a role agent passed its deadline (H3-3); it leaves as a ContentFailure. */
class RoleOverdue extends Error {}

/** Thrown when a unit captured ahead of its dependencies reaches its translation: it waits, captured, for them. */
class CaptureAhead extends Error {}

/**
 * R3-7: a step that could not run at all. A program that is not installed (or not on the PATH) stays
 * missing however often the unit is tried, so the campaign stops with one card that names it; any
 * other infrastructure failure is tried again later. Neither is the unit's attempt.
 */
export function couldNotRun(what: string, infrastructure: string): CampaignStop | TransientFailure {
  const text = infrastructure.trim()
  if (noEndPeriod(text).endsWith(NOT_FOUND_TAIL)) return new CampaignStop('setup', clip(`${what}: ${noEndPeriod(text)}. Install it or put it on the PATH, then check again.`, 400))
  return new TransientFailure(`${what}: ${infrastructure}`)
}

/**
 * R3-11: the `input` of a mismatch that is one of the engine's own checks, not a golden case input.
 * A translator is never told "do not special-case this input" about one, and the reviewer is never
 * asked to look for code that singles one out.
 */
export const CHECK_INPUTS: ReadonlySet<string> = new Set([STATIC_CHECKS_INPUT, SUITE_INPUT, 'the target files', 'the target harness', 'the golden files', 'the golden cases'])

/** R3-11: the lines of a test run's output that name a failing test (TAP, node --test, Vitest, Jest, go test, Mocha), at most three. */
export function failingTestLines(output: string): string[] {
  const found: string[] = []
  for (const raw of output.split(/\r?\n/u)) {
    const line = raw.trim()
    if (!/^(?:not ok\b|✖|×|FAIL\b|●|--- FAIL|\d+\) )/u.test(line)) continue
    const text = clip(line, 120)
    if (!found.includes(text)) found.push(text)
    if (found.length >= 3) break
  }
  return found
}

/** R3-11: what a translator is told about failing carried tests: the count, then the failing tests the output names or how to read them. */
export function suiteFailureText(problem: string | null, out: { stdout: string; stderr: string } | null): string {
  const lead = noEndPeriod(problem ?? 'tests failing')
  const lines = out === null ? [] : failingTestLines(`${out.stdout}\n${out.stderr}`)
  return lines.length > 0 ? `${lead}: ${lines.join('; ')}` : `${lead}. Run campaign_run (command "test") to read which tests fail`
}

/** Why a write of a read-only run was dropped (its writer lock went to another window). */
const READ_ONLY_TEXT = 'Another Cortex window writes this campaign now'

/** Thrown inside a unit's equivalence step when its source changed since it was captured (B.5). */
export class StaleUnit extends Error {
  constructor(message: string, readonly seen: SourceSeen) { super(message) }
}

/** The holder of a campaign's writer lock in another live Cortex process, or null. */
export interface LockHolder { pid: number; session: string; epoch: string | null }

export class CampaignRun {
  readonly store: CampaignStore
  readonly dir: string
  record: HostRecord
  adapter: PairAdapter
  index: SymbolIndex | null = null
  plan: PlanDraft | null = null
  design: CampaignDesign | null = null
  fold: Fold | null = null
  readonly evidence = new Map<string, EvidenceRecord>()
  /** unit -> agent id working it right now (capture included). */
  readonly live = new Map<string, string>()
  /** agent id -> worker. */
  readonly workers = new Map<string, RoleWorker>()
  /** Hashes and baselines that keep the evidence honest (`integrity.json`). */
  integrity: Integrity = emptyIntegrity()
  /** A view of a campaign another session or window drives: it never writes. */
  readOnly = false
  private readonly running = new Map<string, Promise<void>>()
  /** Content failures in a row per unit (they park it at the limit). */
  private readonly failures = new Map<string, number>()
  /** Provider or transient failures in a row per unit (backoff only). */
  private readonly flaky = new Map<string, number>()
  /** Waits for an agent slot in a row per unit (backoff only, P3R2-5). */
  private readonly starved = new Map<string, number>()
  /** Host faults in a row per unit (H3-5): errors that are no failure of the unit's work. */
  private readonly hostFaults = new Map<string, number>()
  /** unit -> the earliest time it may be claimed again. */
  private readonly notBefore = new Map<string, number>()
  /** Provider failures across units, newest last (the campaign circuit). */
  private providerTimes: number[] = []
  private readonly lastTranslator = new Map<string, string>()
  /** The verifier's explanation of a unit's last measured difference (for the translator only). */
  private readonly diagnoses = new Map<string, string>()
  private claiming = false
  private pausedByPerson = false
  private block: CampaignBlock | null = null
  private dirty = true
  private inventoryJob: Promise<void> | null = null
  /** Bumped on stop: a unit loop of an older generation stops at its next step. */
  private generation = 0
  private stalledReported = false
  /** Open activations by agent id (disposed on stop). */
  private readonly activations = new Map<string, { dispose(): Promise<void> }>()
  /** Drains of finished children not settled yet (a slot frees when they settle). */
  private readonly draining = new Set<Promise<void>>()
  /** Cancels this generation's role agents, builds and tests (stop, pause); replaced after them. */
  private abort = new AbortController()
  /** Bumped on a person's pause: a step cut short by it is not an agent failure. */
  private pauses = 0
  /** Target files held by a unit across its translate and compile/repair steps. */
  private readonly targets = new TargetMutex()
  /** Every whole-file write and ledger append of this run, in order (one chain, B.5). */
  private writes: Promise<unknown> = Promise.resolve()
  private pendingSave: Promise<void> | null = null
  private pendingIntegrity: Promise<void> | null = null
  private readonly derivedModules = new Set<string>()
  private derivedQueued = false
  /** Plan-derived lookups, rebuilt when the plan object changes. */
  private planCache: PlanLookups | null = null
  /** Tests reaching each unit (from the index), built once. */
  private reach: Map<string, number> | null = null
  /** The module states a lint ran for (one lint per settled module state). */
  private readonly linted = new Map<string, string>()
  private readonly settling = new Set<string>()
  private wake: { at: number; cancel: () => void } | null = null
  /** The writer lock's heartbeat cancel while this run writes the campaign. */
  private heartbeat: (() => void) | null = null
  private integrating = false
  /** The person accepted the evidence through the kit waiver (the finished record says so). */
  waived = false
  /** The ledger state the last refused done check saw. */
  private doneChecked: string | null = null
  /**
   * The design approval could be checked against the session's own records (R2-1). False while
   * they could not be read: the run then counts as not approved (nothing builds or downloads)
   * until the host reads them.
   */
  consentKnown = true
  /** Since when units wait for an agent slot with no role agent running (P3R2-5), or null. */
  private slotWaitSince: number | null = null
  private slotTimer: (() => void) | null = null
  /** The suite baseline measurement in flight (one at a time). */
  private baselineJob: Promise<void> | null = null
  /** Baseline measurements in a row that could not run (infrastructure), and the timer of the next try (R2-7). */
  private baselineFailures = 0
  private baselineWake: (() => void) | null = null
  /** The timer that asks for the done check again after a re-check that could not run (fix 6). */
  private doneRetry: (() => void) | null = null
  /**
   * The consent the last `applyConsent` applied (R2-1): a read-only view applies the same one each
   * time it reads the record again (R2-8); undefined until one was applied.
   */
  appliedConsent: Consent | null | undefined = undefined
  /**
   * Where a read of the disk stopped (R2-8): ledger bytes folded so far, and the size and time of
   * `campaign.json` and `plan.json` when they were read. A view folds only new ledger lines.
   */
  private diskMark: { ledger: number; record: string; plan: string } | null = null
  /**
   * When the unit loop last advanced (L6): a ledger event, a role agent starting or ending, a build
   * or test run starting or ending, the loop starting or being told to go on. With units left, no
   * role agent, no run in flight and nothing since STALL_CARD_MS, the campaign says so (`stallReason`).
   */
  private lastProgress: number
  /** Builds, tests and harness runs of the engine in flight. */
  private execs = 0
  private stallTimer: (() => void) | null = null
  /** The stall was logged and shown; cleared by the next progress. */
  private stallSaid = false
  /** The files the campaign translates from and into, per plan (the guard asks per write). */
  private codeSets: { plan: PlanDraft; sources: Set<string>; targets: Set<string> } | null = null
  /** Equivalence failures, review rejections and escalations per unit, counted from the ledger (P3R3-6). */
  readonly budgets = new Map<string, UnitBudget>()
  /** Returns from verified or integrated to failed per unit, counted from the ledger (P3R4-2). */
  readonly returns = new Map<string, number>()
  /** The last refused capture per unit, said in the next capture prompt and the claim answer (pass 5 R4-3). */
  readonly captureRefusals = new Map<string, string>()
  /** Units whose capture runs ahead of their dependencies (L5-aw1 pace): they stop at captured until those settle. */
  private readonly ahead = new Set<string>()
  /** The measured mismatches a unit's translator was shown, since its last capture (pass 5 R4-7). */
  private readonly mismatchesSeen = new Map<string, { input: string; expected: string }[]>()
  /** unit -> its target file hashes right after its last passing engine check, taken while it held the files (R3-1). */
  private readonly checked = new Map<string, Record<string, string>>()
  /** Why the last done check refused (N10, R3-5), or null: the Now card and the reminder say it. */
  doneProblem: string | null = null
  /** Why the last done check sent units back to the engine (the host's card says it once), or null (N16). */
  takenBack: string | null = null
  /** The last done check refused on G-VAL or the whole-program check alone: the person may accept the evidence (N15). */
  doneWaivable = false
  /** The workspace file list, kept for a moment (the oracle check lists it at every equivalence). */
  private listed: { at: number; paths: string[]; truncated: boolean } | null = null
  /** Carried test files hashed per campaign (`MAX_TEST_FILES`; the suites lower it). */
  testFileCap = MAX_TEST_FILES
  /**
   * Oracle file -> its size and modification time when its text last matched what is recorded, with
   * the recorded value (MASTER-PLAN D): the oracle is checked at every equivalence, and a file whose
   * stat did not move is not read and hashed again. The entry into integration and the done check
   * read everything (`full`).
   */
  private readonly oracleSeen = new Map<string, string>()

  constructor(readonly session: SessionLike, readonly workspace: string, record: HostRecord, private readonly deps: CampaignDeps, adapter?: PairAdapter) {
    this.record = record
    this.dir = campaignDir(workspace, record.id)
    this.store = new CampaignStore(this.dir, deps.files.fs)
    this.adapter = adapter ?? adapterFor(record.adapter)
    this.lastProgress = deps.now()
  }

  get id(): string { return this.record.id }
  get stage(): CampaignStage { return this.record.stage }
  get hostFields(): HostFields { return { ...DEFAULT_HOST, ...this.record.host } }
  /** Approved: the record says so and the session's own records confirmed it (R2-1). */
  get approved(): boolean { return this.record.design.approved && this.consentKnown }
  /** The approved checks differ from the session's records: nothing is translated, built or checked (R2-1). */
  get held(): boolean { return this.hostFields.stop?.code === 'integrity' }
  get inFlight(): number { return this.live.size }
  /**
   * The design is drafted and waits for the person (L5): the campaign raises its own design approval
   * from here until it is approved, whatever the kit preset is. Never while the campaign is stopped
   * short (a tier the inventory did not accept, a hold) or its records could not be read.
   */
  get designOpen(): boolean {
    return this.record.stage === 'design' && !this.record.design.approved && this.consentKnown && this.plan !== null
      && this.record.design.file !== null && this.hostFields.designDraftedAt !== null && this.hostFields.stop === null
  }
  /** Workspace-relative campaign folder, forward slashes. */
  get relDir(): string { return `.cortex/aidlc/campaigns/${this.dir.replace(/\\/gu, '/').split('/').pop() ?? this.record.id}` }
  /** Units waiting for a backoff to pass (the suites wait for them). */
  get deferred(): number { return this.notBefore.size }

  private setHost(patch: Partial<HostFields>): void {
    this.record = { ...this.record, host: { ...this.hostFields, ...patch } }
  }

  private touch(): void {
    this.dirty = true
    this.deps.changed()
  }

  /**
   * Run one write after every earlier write of this run. Up to eight units finish at once, and on
   * Windows two renames over one file at the same moment fail (EPERM, EBUSY); a late write could
   * also put an older summary over a newer one. The chain keeps going after a failed write.
   */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    // A run that became read-only (its writer lock went to another window) writes nothing more,
    // whatever was queued before: the check runs when the job's turn comes, not when it was queued.
    const next = this.writes.then(() => {
      if (this.readOnly) throw new Halted(READ_ONLY_TEXT)
      return job()
    })
    this.writes = next.catch(() => undefined)
    return next
  }

  /** Settles when every write queued so far is done (the suites await it). */
  flushed(): Promise<void> { return this.writes.then(() => undefined) }

  /** `campaign.json` with the newest record (a save queued and not yet started covers later calls). */
  private save(): Promise<void> {
    if (this.readOnly) return Promise.resolve()
    if (this.pendingSave !== null) return this.pendingSave
    const job = this.enqueue(async () => {
      this.pendingSave = null
      this.record = { ...this.record, updatedAt: iso(this.deps.now()) }
      await retryBusy(() => this.store.writeJson('campaign.json', this.record))
    })
    this.pendingSave = job
    return job
  }

  /** A save nobody waits for: a failure is logged, never an unhandled rejection. */
  private saveLater(): void {
    void this.save().catch(error => { if (!this.readOnly) this.deps.logger.warn(`campaign: saving campaign.json failed: ${String(error)}`) })
  }

  /** `integrity.json` with the newest record (coalesced like `save`). */
  private saveIntegrity(): Promise<void> {
    if (this.readOnly) return Promise.resolve()
    if (this.pendingIntegrity !== null) return this.pendingIntegrity
    const job = this.enqueue(async () => {
      this.pendingIntegrity = null
      await retryBusy(() => this.store.writeJson('integrity.json', this.integrity))
    })
    this.pendingIntegrity = job
    return job
  }

  private writeJson(rel: string, value: unknown): Promise<void> {
    return this.enqueue(() => retryBusy(() => this.store.writeJson(rel, value)))
  }

  private writeText(rel: string, text: string): Promise<void> {
    return this.enqueue(() => retryBusy(() => this.store.writeText(rel, text)))
  }

  private planData(): PlanLookups | null {
    const plan = this.plan
    if (plan === null) return null
    if (this.planCache?.plan !== plan) {
      const order = [...plan.units].sort((a, b) => a.order - b.order || (a.kind === b.kind ? 0 : a.kind === 'skeleton' ? -1 : 1))
      this.planCache = { plan, byId: new Map(plan.units.map(u => [u.id, u])), order, targets: new Map(), wafer: null }
    }
    return this.planCache
  }

  private rootAgent(): AgentLike | undefined { return this.deps.host.agentOf(this.session.id) }

  private timer(fn: () => void, ms: number): () => void {
    if (this.deps.timer !== undefined) return this.deps.timer(fn, ms)
    const t = setTimeout(fn, ms)
    ;(t as { unref?: () => void }).unref?.()
    return () => clearTimeout(t)
  }

  private deadlineTimer(fn: () => void, ms: number): () => void {
    if (this.deps.deadline !== undefined) return this.deps.deadline(fn, ms)
    const t = setTimeout(fn, ms)
    ;(t as { unref?: () => void }).unref?.()
    return () => clearTimeout(t)
  }

  private appendRun(data: Omit<AidlcRecords['plugin:aidlc/run'], 'id' | 'kind' | 'goal'>): void {
    const agent = this.rootAgent()
    const record: AidlcRecords['plugin:aidlc/run'] = { id: this.id, kind: this.runKind(), goal: agent === undefined ? null : this.deps.goal.view(agent)?.id ?? null, ...data }
    try {
      if (this.deps.appendRun !== undefined) this.deps.appendRun(record)
      else this.deps.host.append(this.session, 'plugin:aidlc/run', record)
    } catch (error) {
      this.deps.logger.warn(`campaign: a run record failed: ${String(error)}`)
    }
  }

  // ---- creation and loading ---------------------------------------------------------------------

  /** A new campaign for a detection: the adapter from the pair (or the refactor kind). */
  static fresh(session: SessionLike, workspace: string, detect: Detect, workers: number, deps: CampaignDeps, workspacePaths: readonly string[] = []): CampaignRun | null {
    const adapter = detect.kind === 'refactor' ? adapterFor('refactor:in-place', workspacePaths) : detect.pair === null ? null : adapterForPair(detect.pair)
    if (adapter === null) return null
    const at = iso(deps.now())
    const id = campaignIdFor(session.id, detect.at, adapter.id)
    const record: HostRecord = {
      ...newCampaignRecord({ id, adapter: adapter.id, pair: detect.pair ?? adapter.label, roots: ['.'], targetRoot: TARGET_ROOTS[adapter.id], detection: detect, at, workers }),
      host: { ...DEFAULT_HOST },
    }
    return new CampaignRun(session, workspace, record, deps, adapter)
  }

  /**
   * The campaign of a run id from disk, or null. With `recover` (the default) units in a transient
   * state go back to their durable state at once; the host loads without it, checks the writer
   * lock first and then calls `recoverAfterRestart` (a read-only view never appends). `open: false`
   * reads only: the store's folders are not made and no leftover temp file is removed (a view must
   * never remove the temp file a writer is about to rename); a run that becomes the writer calls
   * `store.open()` itself.
   */
  static async load(session: SessionLike, workspace: string, id: string, deps: CampaignDeps, options: { recover?: boolean; open?: boolean } = {}): Promise<CampaignRun | null> {
    const store = new CampaignStore(campaignDir(workspace, id), deps.files.fs)
    // R2-8: the record's and the plan's size and time before they are read (a change after it is seen next time).
    const marks = { record: await statKey(deps.files, campaignDir(workspace, id), 'campaign.json'), plan: await statKey(deps.files, campaignDir(workspace, id), 'plan.json') }
    const raw = await store.readJson<unknown>('campaign.json')
    const base = readCampaignRecord(raw)
    if (base === null) return null
    const extra = (raw as { host?: Partial<HostFields> }).host
    // The in-place refactor adapter is fitted to the project found in the workspace (as at the start).
    const adapter = base.adapter === 'refactor:in-place' ? adapterFor(base.adapter, await deps.files.list(workspace)) : undefined
    const run = new CampaignRun(session, workspace, { ...base, host: { ...DEFAULT_HOST, ...(typeof extra === 'object' && extra !== null ? extra : {}) } }, deps, adapter)
    if (options.open !== false) await run.store.open()
    run.plan = await run.store.readJson<PlanDraft>('plan.json')
    run.design = await run.store.readJson<CampaignDesign>('design.json')
    run.integrity = readIntegrity(await run.store.readJson<unknown>('integrity.json'))
    const ledger = await run.store.readLedger()
    // Only whole lines count as folded: a line being appended now is read again by the next refresh.
    run.diskMark = { ledger: Buffer.byteLength(ledger.slice(0, ledger.lastIndexOf('\n') + 1)), ...marks }
    if (run.plan !== null) {
      // The fold of `foldLedger`, with every applied event also counted into the units' budgets (P3R3-6).
      const fold = initialFold(run.plan.units.map(u => u.id), iso(deps.now()))
      for (const line of ledger.split('\n')) {
        const trimmed = line.trim()
        if (trimmed === '') continue
        let parsed: unknown
        try { parsed = JSON.parse(trimmed) } catch { fold.skipped++; continue }
        const event = readEvent(parsed)
        if (event === null) { fold.skipped++; continue }
        if (applyEvent(fold, event)) countBudget(run.budgets, event, run.returns)
      }
      run.fold = fold
      for (const [unitId, unit] of run.fold.units) {
        if (unit.evidenceRef === null) continue
        const ev = readEvidence(await run.store.readJson<unknown>(unit.evidenceRef))
        if (ev !== null) run.evidence.set(unitId, ev)
      }
    }
    // Notes are read back, so the first note after a restart keeps the earlier ones.
    const notes = await run.store.readJson<unknown>('notes.json')
    if (typeof notes === 'object' && notes !== null && !Array.isArray(notes)) {
      for (const [unitId, list] of Object.entries(notes as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue
        const kept = list.filter((n): n is { at: string; note: string } => typeof n === 'object' && n !== null && typeof (n as { at?: unknown }).at === 'string' && typeof (n as { note?: unknown }).note === 'string').slice(-5)
        if (kept.length > 0) run.notes.set(unitId, kept)
      }
    }
    if (options.recover !== false) await run.recoverAfterRestart()
    return run
  }

  /** Restart (B.5): a unit in a transient state with no live worker returns to its durable state. */
  async recoverAfterRestart(): Promise<void> {
    const fold = this.fold
    if (fold === null || this.readOnly) return
    const at = iso(this.deps.now())
    const back = recover(fold, new Set(), at)
    if (back.length === 0) return
    await this.enqueue(async () => {
      await this.store.append(back)
      for (const event of back) applyEvent(fold, event)
    })
    this.touch()
  }

  /**
   * The approval and its terms from the session's own records (R2-1), over whatever `campaign.json`
   * says: a design the records never approved is not approved (its stage goes back to design, and
   * the oracle recorded at that approval is dropped), approved terms that were changed on disk are
   * put back, and the pane's approval traces are only the recorded ones. `null` (the records could
   * not be read): not approved until the host reads them. For an approved design the oracle and the
   * suite baseline on disk must be the recorded ones (else the campaign is held with an integrity
   * stop, never recorded again), and a done or integrating stage must be what the records and the
   * ledger allow (4c). Returns what was put back and what holds the campaign; a writer saves the
   * corrected record, a read-only view only shows it.
   */
  async applyConsent(consent: Consent | null): Promise<ConsentChange> {
    this.appliedConsent = consent
    if (consent === null) { this.consentKnown = false; this.touch(); return { corrected: null, held: null, dirty: false } }
    this.consentKnown = true
    const was = this.record
    const changed: string[] = []
    const held: string[] = []
    let save = false
    let record: HostRecord = was
    if (consent.approved) {
      record = { ...record, design: { ...record.design, approved: true, approvedAt: consent.approvedAt ?? record.design.approvedAt } }
      const t = consent.terms
      if (t !== null) {
        // The network choice may only narrow after the approval (`/aidlc campaign offline`). The
        // narrowest choice counts (R3-4): offline only in the approval, in a later record of the
        // host, or on disk; a record on disk that widens it again is put back.
        const want: ApprovalTerms = {
          floor: t.floor, share: t.share, unjustifiedUnsafe: t.unjustifiedUnsafe, lintWarnings: t.lintWarnings, unsafeBudget: t.unsafeBudget,
          policy: t.policy, network: consent.offline === true || record.design.network === 'offline-only' ? 'offline-only' : t.network, targetRoot: t.targetRoot,
          adapter: t.adapter ?? record.adapter, roots: t.roots ?? [...record.roots],
        }
        if (!sameTerms(termsOf(record), want)) {
          changed.push('the approved terms')
          record = {
            ...record, unsafeBudget: want.unsafeBudget, policy: want.policy, targetRoot: want.targetRoot, adapter: want.adapter!, roots: [...want.roots!],
            thresholds: { ...record.thresholds, floor: want.floor, share: want.share, unjustifiedUnsafe: want.unjustifiedUnsafe, lintWarnings: want.lintWarnings },
            design: { ...record.design, network: want.network },
          }
        }
        // Roots too long for the note are only compared (no way to put them back): a change holds the campaign.
        if (t.roots === undefined && t.rootsHash !== undefined && rootsHash(record.roots) !== t.rootsHash) held.push('the source folders')
      }
    } else {
      if (was.design.approved) changed.push('the design approval')
      record = { ...record, design: { ...record.design, approved: false, approvedAt: null } }
      if (record.stage === 'running' || record.stage === 'integrating' || record.stage === 'done') {
        changed.push(`the stage (${record.stage})`)
        record = { ...record, stage: 'design' }
      }
    }
    const recorded = consent.paneApprovals.slice(-20)
    const onDisk = { ...DEFAULT_HOST, ...was.host }.paneApprovals
    // A task the records hold no pane trace for was added on disk (the times differ by design: the
    // host noted its own clock, the records carry the event time).
    if (onDisk.some(e => !recorded.some(r => r.task === e.task))) changed.push('the pane approvals')
    this.record = { ...record, host: { ...DEFAULT_HOST, ...record.host, paneApprovals: recorded } }
    if (record.adapter !== was.adapter) {
      // A changed adapter (golden to test-suite, say) is put back with the approved one.
      this.adapter = adapterFor(record.adapter, record.adapter === 'refactor:in-place' ? await this.deps.files.list(this.workspace) : [])
    }
    if (!consent.approved) {
      // 4a: an oracle is recorded only at an approval; without one in the records none counts, so the
      // real approval records it afresh (a shell rewrite to `tests: {}` never makes it skip).
      const i = this.integrity
      if (i.tests !== null || i.inline !== null || i.config !== null || i.suite !== null) {
        const cleared: Integrity = { ...i, tests: null, inline: null, config: null, suite: null }
        delete cleared.partial
        this.integrity = cleared
        this.oracleSeen.clear()
        save = true
      }
      this.reach = null
    } else {
      // 4b: the oracle and the suite baseline on disk must be the recorded ones; never recorded again.
      const disk = oracleDigest(this.integrity)
      if (consent.oracle === undefined ? disk !== null : consent.oracle !== disk) {
        if (await this.finishOracleWrite(consent)) save = true
        else held.push('the carried tests, inline tests or test runner configuration')
      }
      const suite = this.integrity.suite
      const want = consent.suite
      if (want === undefined) {
        // A baseline on disk with no record of it: the measurement was cut short between writing
        // integrity.json and its record (or the file was written by something else). Either way it is
        // not evidence: dropped and measured again (an in-place campaign already touched stops with
        // the baseline reason instead, ensureSuiteBaseline).
        if (suite !== null) { this.integrity = { ...this.integrity, suite: null }; save = true }
      } else if (suite === null || suite.passed !== want.passed || suite.failed !== want.failed) held.push('the carried test baseline')
      // 4c: a stage further on than the ledger and the records allow goes back.
      if (this.record.stage === 'done' && !(consent.finished === true && this.allSettled() && (consent.waived === true || this.gvalNow().pass))) {
        changed.push('the stage (done)')
        this.record = { ...this.record, stage: this.allSettled() ? 'integrating' : 'running' }
      }
      if (this.record.stage === 'integrating' && !this.allSettled()) {
        if (!changed.includes('the stage (done)')) changed.push('the stage (integrating)')
        this.record = { ...this.record, stage: 'running' }
      }
      if (consent.waived === true) this.waived = true
    }
    const stop = this.hostFields.stop
    if (held.length > 0) {
      const message = heldText(held.join(', '))
      if (stop?.code !== 'integrity' || stop.message !== message) { this.setHost({ stop: { code: 'integrity', message } }); save = true }
      this.claiming = false
    } else if (stop?.code === 'integrity') {
      // The checks are as recorded again (restored): the hold is lifted.
      this.setHost({ stop: null })
      save = true
    }
    this.planCache = null
    if ((changed.length > 0 || save) && !this.readOnly) {
      await this.save()
      await this.saveIntegrity()
    }
    this.touch()
    return { corrected: changed.length === 0 ? null : changed.join(', '), held: held.length === 0 ? null : held.join(', '), dirty: changed.length > 0 || save }
  }

  /** The approval run record note of this campaign with the oracle just recorded (the host appends it when the design is approved). */
  approvalNote(): string { return approvalNote(this.record, oracleDigest(this.integrity)) }

  /**
   * The checks record is appended before `integrity.json` is written (`recordOracle`, `scaffold`). A
   * crash between the two leaves the disk at the digest recorded before (or none) while the newest
   * record names the new one. When the disk is exactly that previous digest and the oracle computed
   * from the workspace now is the newest recorded digest, the write is finished (the caller saves);
   * anything else is a change outside Cortex and holds the campaign. Never for a held campaign.
   */
  private async finishOracleWrite(consent: Consent): Promise<boolean> {
    const newest = consent.oracle
    if (newest === undefined || newest === null || this.held) return false
    if (oracleDigest(this.integrity) !== (consent.oraclePrevious ?? null)) return false
    const computed = this.withOracle(await this.computeOracle())
    if (oracleDigest(computed) !== newest) return false
    this.integrity = computed
    this.oracleSeen.clear()
    this.reach = null
    return true
  }

  /**
   * A run record of the campaign's own that changes nothing in the run (R2-1): the live run's state
   * and phase again, with a note the next load reads (the oracle digest, the suite baseline). Not
   * written when the live run is another or ended, or the run is read-only.
   */
  private noteRecord(note: string): boolean {
    const live = this.deps.host.liveOf(this.session).run
    if (this.readOnly || live === null || live.id !== this.id || ['finished', 'cancelled', 'failed'].includes(live.state)) return false
    // R3-1: only a note the host marked is read back; without the key nothing is recorded (the next
    // load then holds the campaign or counts it as not approved, never the other way round).
    const marked = this.deps.mark?.(this.id, note) ?? null
    if (marked === null) {
      this.deps.logger.warn(`campaign ${this.id}: a record could not be marked by the host, so it was not written (${note.slice(0, 40)})`)
      return false
    }
    this.appendRun({ state: live.state, phase: live.phase, note: marked })
    return true
  }

  /** The oracle was recorded or changed after the approval note: its digest goes into the records. */
  private announceOracle(): void {
    this.noteRecord(oracleNote(oracleDigest(this.integrity)))
  }

  /**
   * The integrity record as it is on disk now ("Check again" on a hold: the person restored the
   * file). Writes queued before are flushed first, so nothing of this run's own is lost.
   */
  async rereadIntegrity(): Promise<void> {
    await this.flushed()
    this.integrity = readIntegrity(await this.store.readJson<unknown>('integrity.json'))
    this.reach = null
  }

  /** Save the record and the integrity record as they are (after `applyConsent` put something back). */
  async persist(): Promise<void> {
    if (this.readOnly) return
    await this.save()
    await this.saveIntegrity()
  }

  /** This session writes the campaign from now on (kept for the approval records, R2-1). */
  async noteSession(sessionId: string): Promise<void> {
    const list = Array.isArray(this.hostFields.sessions) ? this.hostFields.sessions.filter((s): s is string => typeof s === 'string') : []
    if (list.at(-1) === sessionId || this.readOnly) return
    this.setHost({ sessions: [...list.filter(s => s !== sessionId), sessionId].slice(-8) })
    await this.save()
  }

  /**
   * A read-only view reads what the writer changed since its last read (R2-8), cheaply at the D.1
   * scale: the sizes and times of `units.jsonl`, `campaign.json` and `plan.json` decide; only new
   * ledger lines are folded (the ledger is append-only), only the evidence of the units they name is
   * read, and a re-read record gets the same consent as the view's first load (never a forged
   * approval or stage). `reload`: a full load is needed (the ledger shrank or was rewritten, the
   * plan changed, or the record cannot be read); `changed`: something moved; `same`: nothing did.
   */
  async refreshFromDisk(): Promise<'same' | 'changed' | 'reload'> {
    const mark = this.diskMark
    if (mark === null || (this.fold === null && this.plan !== null)) return 'reload'
    if (await statKey(this.deps.files, this.dir, 'plan.json') !== mark.plan) return 'reload'
    let changed = false
    const size = await sizeOf(this.deps.files, this.dir, 'units.jsonl')
    if (size < mark.ledger) return 'reload'
    if (size > mark.ledger) {
      const tail = await readFrom(this.deps.files, this.dir, 'units.jsonl', mark.ledger)
      if (tail === null) return 'reload'
      const complete = tail.slice(0, tail.lastIndexOf('\n') + 1)
      if (complete !== '') {
        const touched = new Set<string>()
        const fold = this.fold
        for (const line of complete.split('\n')) {
          const trimmed = line.trim()
          if (trimmed === '' || fold === null) continue
          let parsed: unknown
          try { parsed = JSON.parse(trimmed) } catch { fold.skipped++; continue }
          const event = readEvent(parsed)
          if (event === null) { fold.skipped++; continue }
          if (applyEvent(fold, event)) { touched.add(event.unit); countBudget(this.budgets, event, this.returns) }
        }
        mark.ledger += Buffer.byteLength(complete)
        for (const id of touched) {
          const ref = this.fold?.units.get(id)?.evidenceRef ?? null
          if (ref === null) continue
          const ev = readEvidence(await this.store.readJson<unknown>(ref))
          if (ev !== null) this.evidence.set(id, ev)
        }
        changed = true
      }
    }
    const recordKey = await statKey(this.deps.files, this.dir, 'campaign.json')
    if (recordKey !== mark.record) {
      const raw = await this.store.readJson<unknown>('campaign.json')
      const base = readCampaignRecord(raw)
      if (base === null) return 'reload'
      mark.record = recordKey
      const extra = (raw as { host?: Partial<HostFields> }).host
      this.record = { ...base, host: { ...DEFAULT_HOST, ...(typeof extra === 'object' && extra !== null ? extra : {}) } }
      if (base.adapter !== this.adapter.id) this.adapter = adapterFor(base.adapter, base.adapter === 'refactor:in-place' ? await this.deps.files.list(this.workspace) : [])
      // The view's own consent again: the record on disk never decides the approval or the stage.
      if (this.appliedConsent !== undefined) await this.applyConsent(this.appliedConsent)
      changed = true
    }
    if (changed) this.touch()
    return changed ? 'changed' : 'same'
  }

  /** First write of a new campaign: the folder, its record, the writer lock. */
  async open(): Promise<void> {
    await this.store.open()
    await this.save()
    await this.takeLock()
  }

  // ---- the writer lock (one ledger writer across Cortex windows) --------------------------------------

  /** The holder of this campaign's writer lock when it is another live Cortex process, or null. */
  async lockHolder(): Promise<LockHolder | null> {
    return lockHolderOf(await this.store.readJson<unknown>(WRITER_LOCK), this.deps.now())
  }

  /**
   * R3-01: this run's own token in the lock it writes. Two runs of one process (the host of a child
   * that was reloaded and the host of the next child) have the same pid, so the pid cannot say whose
   * lock a file is; the token can.
   */
  private readonly lockOwner = randomUUID()

  private lockContent(): Record<string, unknown> {
    return { v: 1, pid: process.pid, epoch: this.deps.host.epoch, session: this.session.id, owner: this.lockOwner, at: iso(this.deps.now()) }
  }

  /**
   * Remove the writer lock only while the file still names this run (R3-01): a lock another run
   * took meanwhile (the next host after a service reload) stays, so that run remains the one writer.
   */
  private async removeOwnLock(): Promise<void> {
    try {
      const lock = await this.store.readJson<{ owner?: unknown }>(WRITER_LOCK)
      if (lock === null || typeof lock !== 'object' || lock.owner !== this.lockOwner) return
      await this.deps.files.fs.rm(join(this.dir, WRITER_LOCK))
    } catch (error) {
      this.deps.logger.warn(`campaign: removing the writer lock failed: ${String(error)}`)
    }
  }

  /** This process and session write the campaign from now on; the lock's `at` is refreshed while it does. */
  async takeLock(): Promise<void> {
    if (this.readOnly) return
    await this.writeJson(WRITER_LOCK, this.lockContent())
    this.startHeartbeat()
  }

  /** Give the writer lock back (stop, host shutdown); best effort. */
  async dropLock(): Promise<void> {
    this.stopHeartbeat()
    if (this.readOnly) return
    await this.enqueue(() => this.removeOwnLock()).catch(error => this.deps.logger.warn(`campaign: removing the writer lock failed: ${String(error)}`))
  }

  private startHeartbeat(): void {
    if (this.heartbeat !== null) return
    const every = this.deps.every ?? ((fn: () => void, ms: number) => {
      const t = setInterval(fn, ms)
      ;(t as { unref?: () => void }).unref?.()
      return () => clearInterval(t)
    })
    this.heartbeat = every(() => { void this.beat() }, LOCK_HEARTBEAT_MS)
  }

  private stopHeartbeat(): void {
    const cancel = this.heartbeat
    this.heartbeat = null
    cancel?.()
  }

  /**
   * One heartbeat, through the write chain: the lock's `at` is written again while this process is
   * the writer. A lock another live process took meanwhile (this one was stale to it) is left alone
   * and this run stops writing in the same step (`loseLock`); a missing lock is written again.
   */
  async beat(): Promise<void> {
    if (this.readOnly || this.heartbeat === null || this.stage === 'cancelled' || this.stage === 'done') { this.stopHeartbeat(); return }
    try {
      await this.enqueue(async () => {
        if (this.heartbeat === null) return
        const other = lockHolderOf(await this.store.readJson<unknown>(WRITER_LOCK), this.deps.now())
        if (other !== null) {
          this.loseLock(other)
          return
        }
        await retryBusy(() => this.store.writeJson(WRITER_LOCK, this.lockContent()))
      })
    } catch (error) {
      if (!this.readOnly) this.deps.logger.warn(`campaign: refreshing the writer lock failed: ${String(error)}`)
    }
  }

  /**
   * Another live process writes this campaign now (S2-1, one ledger writer): read-only at once,
   * so every write queued behind this step is dropped, in-flight steps cancelled, no more claims;
   * the host moves the session to its views (card: another window runs the campaign).
   */
  private loseLock(holder: LockHolder): void {
    this.readOnly = true
    this.detach()
    // The view it becomes reads the disk afresh once (its own writes are not in the disk mark).
    this.diskMark = null
    this.pendingSave = null
    this.pendingIntegrity = null
    this.deps.logger.warn(`campaign ${this.id}: another Cortex window (pid ${String(holder.pid)}) took the writer lock; this window only shows the campaign now`)
    try { this.deps.onLockLost?.(this, holder) } catch (error) { this.deps.logger.warn(`campaign: moving the campaign to a view failed: ${String(error)}`) }
    this.touch()
  }

  /**
   * Stop driving this campaign without writing anything (its session is gone, another session now
   * drives it): no claims, in-flight steps cancelled, no ledger events, no records.
   */
  detach(): void {
    this.stopHeartbeat()
    this.generation++
    this.claiming = false
    this.abort.abort()
    this.abort = new AbortController()
    this.cancelWake()
    this.cancelSlotTimer()
    this.cancelStallTimer()
    this.cancelRetries()
    this.targets.clear()
  }

  /** The baseline and done-check retry timers (stop, detach). */
  private cancelRetries(): void {
    const baseline = this.baselineWake
    const done = this.doneRetry
    this.baselineWake = null
    this.doneRetry = null
    baseline?.()
    done?.()
  }

  /**
   * The session's root agent was disposed (R2-11): this run writes nothing more (read-only, in-flight
   * steps cancelled, writes still queued dropped) and gives its writer lock back, so the next agent
   * of the session (or another session) loads the campaign afresh; units left in a transient state
   * return to their durable state at that load.
   */
  async retire(): Promise<void> {
    const writer = !this.readOnly
    this.readOnly = true
    this.detach()
    this.pendingSave = null
    this.pendingIntegrity = null
    if (!writer) return
    await this.writes
    await this.removeOwnLock()
  }

  // ---- inventory and design -----------------------------------------------------------------------

  /**
   * Read-only inventory (host code), then the design draft; runs once per start. An inventory that
   * ended because the campaign was stopped, retired or handed to another window (`Halted`, R3-2)
   * leaves no stop and no job behind, so "start campaign" runs it again.
   */
  startInventory(): Promise<void> {
    if (this.inventoryJob === null) {
      const job: Promise<void> = this.inventory().catch(error => {
        if (error instanceof Halted) {
          if (this.inventoryJob === job) this.inventoryJob = null
          return
        }
        // An inventory that was started again meanwhile (R3-1) answers for itself.
        if (this.inventoryJob !== job) return
        this.deps.logger.warn(`campaign inventory failed: ${String(error)}`)
        this.setHost({ stop: { code: 'tier', message: `The inventory failed: ${clip(String(error), 300)}` } })
        this.touch()
      })
      this.inventoryJob = job
    }
    return this.inventoryJob
  }

  /** What an inventory leaves behind is dropped, so the next `startInventory` reads the code base afresh. */
  private resetInventory(): void {
    this.setHost({ stop: null })
    this.plan = null
    this.fold = null
    this.design = null
    this.index = null
    this.inventoryJob = null
  }

  /**
   * R3-1: "Check again" or "start campaign" on a campaign that stopped at the inventory (a failed
   * inventory, an index tier that is not accepted, two modules into one target file): the stop and
   * everything the inventory drafted are dropped and the stage is the inventory again. The caller
   * runs `startInventory`. False when the campaign is not stopped there.
   */
  retryInventory(): boolean {
    if (this.readOnly || this.stage !== 'inventory' || this.hostFields.stop?.code !== 'tier') return false
    this.resetInventory()
    this.touch()
    return true
  }

  private async inventory(): Promise<void> {
    // R3-2: a stop, a retirement or a lost writer lock while the inventory reads ends it here: no
    // stop card for it, no design stage put back over a cancelled record, no approval opened.
    const signal = this.abort.signal
    const live = (): void => { if (this.stage === 'cancelled' || this.readOnly || signal.aborted) throw new Halted('The campaign was stopped') }
    const paths = await this.deps.files.list(this.workspace)
    live()
    const exts = new Set(this.adapter.sourceExts)
    // An in-place refactor names no source extensions: every file of a known language counts.
    const wanted = (p: string): boolean => (exts.size > 0 ? exts.has(extOf(p)) : langOf(p) !== null)
    const sources = paths.filter(p => !p.startsWith('node_modules/') && !p.startsWith('.cortex/') && wanted(p)).slice(0, MAX_SOURCE_FILES)
    const files: SourceFile[] = []
    let bytes = 0
    for (const rel of sources) {
      const text = await this.deps.files.read(join(this.workspace, rel))
      live()
      if (text === null) continue
      bytes += text.length
      if (bytes > 64 * 1024 * 1024) break
      files.push({ path: rel, text })
    }
    const index = await buildIndex(files, { root: this.workspace, ...this.deps.ladder })
    live()
    this.index = index
    const tier = primaryTier(index, this.adapter.sourceLangs)
    for (const lang of this.adapter.sourceLangs) {
      const info = index.tiers.find(t => t.lang === lang)
      if (info === undefined) continue
      const accepted = tierAccepted(lang, info.tier)
      if (!accepted.ok) {
        this.setHost({ stop: { code: 'tier', message: accepted.reason } })
        this.record = { ...this.record, detection: countedDetection(this.record.detection, index.summary), index: { tiers: index.tiers, primary: tier, summary: index.summary } }
        await this.save()
        this.touch()
        return
      }
    }
    await this.writeJson('index/summary.json', { tiers: index.tiers, summary: index.summary })
    await this.writeJson('index/index.json', index)
    // R3-7: the pair decides how its units are cut (js->ts: one unit per file, no skeleton units).
    const plan = buildPlan(index, this.adapter.planOptions)
    live()
    this.plan = plan
    await this.writeJson('plan.json', plan)
    const toolchain = await this.probe()
    live()
    // R3-6: the design lists the added project files where the engine writes them (rust/Cargo.toml, go/go.mod).
    const design = draftDesign({
      id: this.id, adapter: this.adapter, index, plan, workspacePaths: paths, tier, toolchain, targetRoot: this.record.targetRoot,
      liveVerified: liveVerified(this.adapter.id), policy: this.record.policy, unsafeBudget: this.record.unsafeBudget, choice: this.record.design.network,
    })
    this.design = design
    await this.writeJson('design.json', design)
    await this.writeText('design.md', renderDesign(design))
    // N2 (A07 request 32): two modules that would be written into one target file. The campaign
    // stops here, at the inventory, with the design on disk (it lists the files): nothing is
    // approved, scaffolded or translated while one translation would write over another.
    const collision = collisionProblem(design)
    if (collision !== null) {
      this.setHost({ stop: { code: 'tier', message: clip(collision, 400) } })
      this.record = { ...this.record, toolchain, detection: countedDetection(this.record.detection, index.summary), index: { tiers: index.tiers, primary: tier, summary: index.summary } }
      await this.save()
      this.touch()
      return
    }
    live()
    this.fold = initialFold(plan.units.map(u => u.id), iso(this.deps.now()))
    const hashes = Object.fromEntries(plan.units.map(u => [u.id, u.hash]))
    this.record = {
      ...this.record, stage: 'design', toolchain, detection: countedDetection(this.record.detection, index.summary),
      index: { tiers: index.tiers, primary: tier, summary: index.summary },
      plan: { units: plan.stats.units, modules: plan.modules.length, hashes },
      design: { ...this.record.design, file: `${this.relDir}/design.md` },
    }
    this.setHost({ designDraftedAt: iso(this.deps.now()) })
    await this.save()
    this.touch()
  }

  /** The symbol index (read back from the campaign folder after a restart), or null. */
  private async loadIndex(): Promise<SymbolIndex | null> {
    if (this.index === null) this.index = await this.store.readJson<SymbolIndex>('index/index.json')
    return this.index
  }

  /** The toolchain report (probed inside the root's confinement). */
  async probe(): Promise<ToolchainReport> {
    const report = await probeToolchain({ adapter: this.adapter, runner: this.deps.runner, session: this.session, workspace: this.workspace, targetRoot: this.record.targetRoot, signal: this.abort.signal })
    this.record = { ...this.record, toolchain: report }
    return report
  }

  /** The person chose the network mode (only before approval may it widen). */
  async setNetwork(choice: 'allow-listed' | 'offline-only'): Promise<{ ok: boolean; message: string }> {
    if (choice === 'allow-listed' && this.approved && this.record.design.network === 'offline-only') {
      return { ok: false, message: 'The design was approved with offline only; the registries stay closed for this campaign.' }
    }
    const narrowed = choice === 'offline-only' && this.approved && this.record.design.network !== 'offline-only'
    this.record = { ...this.record, design: { ...this.record.design, network: choice } }
    // R3-4: a choice narrowed after the approval lives in the session's records too, so a record on
    // disk that says "allow listed" again is put back at the next load. Pass 1 R4-3: so does every
    // choice of the person before the approval, and the approval takes the narrowest of the record
    // and the newest recorded choice (a rewritten campaign.json never widens what the person chose).
    if (narrowed) this.noteRecord(NETWORK_NOTE)
    else if (!this.approved) this.noteRecord(choice === 'offline-only' ? NETWORK_NOTE : NETWORK_OPEN_NOTE)
    if (this.design !== null) {
      this.design = { ...this.design, network: { ...this.design.network, choice } }
      await this.writeJson('design.json', this.design)
      await this.writeText('design.md', renderDesign(this.design))
    }
    await this.save()
    this.touch()
    return { ok: true, message: choice === 'offline-only' ? 'Campaign builds run offline only: nothing is downloaded, and a unit that needs a missing package is parked.' : 'Campaign builds may download from the registries listed in the design, offline first.' }
  }

  /** A design approval of the campaign's design task the pane recorded (A11's trace record). */
  async notePaneApproval(task: number, at: string): Promise<void> {
    const list = this.hostFields.paneApprovals
    if (list.some(entry => entry.task === task && entry.at === at)) return
    this.setHost({ paneApprovals: [...list, { task, at }].slice(-20) })
    await this.save()
  }

  /** Did the pane record an approval of this task at or after `since`? */
  paneApproved(task: number, since: number): boolean {
    return this.hostFields.paneApprovals.some(entry => entry.task === task && Date.parse(entry.at) >= since)
  }

  /**
   * The person approved the design: the host saw the pane's approval trace for the campaign's design
   * task and a fresh kit verdict that the design approval is satisfied. The carried tests (and the
   * tests inside in-place unit files) are recorded now: they are the oracle from here on.
   */
  async markApproved(at: string): Promise<void> {
    if (this.approved || this.readOnly || this.held) return
    this.record = { ...this.record, design: { ...this.record.design, approved: true, approvedAt: at } }
    await this.save()
    await this.recordOracle()
    // The campaign's own design gate is lifted: the goal is the orchestrator's for the plan (B.4a).
    const agent = this.rootAgent()
    if (agent !== undefined) this.deps.goal.releaseDesignGate(agent)
    this.touch()
  }

  /**
   * The third trace of a campaign design approval (beside the transcript card and the marked run
   * record): `approval.json` in the campaign folder, written by the host, with who approved, when,
   * the approved terms and the oracle digest. It is a trace for a reader of the folder only: nothing
   * is ever read back from it (the approval lives in the session's records, R2-1).
   */
  async noteApprovalTrace(by: 'pane' | 'chat' | 'kit', at: string): Promise<void> {
    if (this.readOnly || !this.record.design.approved) return
    await this.writeJson('approval.json', { v: 1, id: this.id, at, by, terms: termsOf(this.record), oracle: oracleDigest(this.integrity) })
      .catch(error => this.deps.logger.warn(`campaign: writing the approval trace failed: ${String(error)}`))
  }

  /** The design was revised after the person asked for changes: an approval must be newer than this. */
  async noteDesignRevised(): Promise<void> {
    if (this.readOnly || this.record.stage !== 'design' || this.record.design.approved) return
    this.setHost({ designDraftedAt: iso(this.deps.now()) })
    await this.save()
    this.touch()
  }

  /**
   * Is this workspace-relative file one the campaign translates from (`source`) or into (`target`)?
   * Anything under a target folder of its own counts as a target. Null for every other file. The
   * guard asks this for the writes of agents that are not the engine's role agents (L5, L6).
   */
  codeFile(rel: string): 'source' | 'target' | null {
    const norm = fileKey
    const plan = this.plan
    if (plan !== null && this.codeSets?.plan !== plan) {
      this.codeSets = { plan, sources: new Set(plan.units.flatMap(u => u.files).map(norm)), targets: new Set(plan.units.flatMap(u => this.targetsOf(u)).map(norm)) }
    }
    const key = norm(rel)
    const root = norm(this.record.targetRoot).replace(/\/+$/u, '')
    if (root !== '' && root !== '.' && (key === root || key.startsWith(`${root}/`))) return 'target'
    if (plan === null || this.codeSets === null) return null
    if (this.codeSets.targets.has(key)) return 'target'
    return this.codeSets.sources.has(key) ? 'source' : null
  }

  /**
   * Does a build diagnostic's file name a planned target file (R3-8)? The path may be absolute,
   * workspace-relative or relative to the target root, so every trailing part of it is tried.
   */
  private plannedTarget(file: string): boolean {
    this.codeFile(file)
    const sets = this.codeSets
    if (sets === null) return false
    const root = fileKey(this.record.targetRoot).replace(/\/+$/u, '')
    const parts = fileKey(file).split('/')
    for (let i = 0; i < parts.length; i++) {
      const tail = parts.slice(i).join('/')
      if (sets.targets.has(tail) || (root !== '' && root !== '.' && sets.targets.has(`${root}/${tail}`))) return true
    }
    return false
  }

  /**
   * Is this workspace-relative path a carried test file or test data the oracle covers (R3-4 of pass
   * 5)? Any file under a test folder (tests, fixtures, snapshots, expected outputs, mocks) outside a
   * target folder of the campaign's own, once the design is approved; a planned source or target
   * file is the campaign's code, not its oracle. The guard denies tool writes to these.
   */
  inTestTree(rel: string): boolean {
    return this.integrity.tests !== null && inTestFolder(rel) && this.codeFile(rel) === null
  }

  /** The workspace files, listed at most every two seconds (the oracle is checked at every equivalence). */
  private async listWorkspace(fresh = false): Promise<string[]> {
    const now = this.deps.now()
    if (!fresh && this.listed !== null && Math.abs(now - this.listed.at) < 2_000) return this.listed.paths
    const files = this.deps.files
    const listing = typeof files.listed === 'function' ? await files.listed(this.workspace) : { paths: await files.list(this.workspace), truncated: false }
    const paths = listing.paths.map(p => p.replace(/\\/gu, '/'))
    this.listed = { at: now, paths, truncated: listing.truncated }
    return paths
  }

  /**
   * Does an oracle file still hold what is recorded for it? A file whose size and modification time
   * are those of its last matching read is not read again, unless `full`. Without a `stat` port every
   * call reads.
   */
  private async oracleFileHolds(kind: 'test' | 'inline' | 'config', rel: string, recorded: string, full: boolean, holds: (text: string | null) => boolean): Promise<boolean> {
    const files = this.deps.files
    let key: string | null = null
    if (typeof files.stat === 'function') {
      try {
        const info = await files.stat(join(this.workspace, rel))
        key = `${info === null ? 'missing' : `${info.size}:${info.mtimeMs}`}|${recorded}`
      } catch { key = null }
    }
    const id = `${kind}:${rel}`
    if (!full && key !== null && this.oracleSeen.get(id) === key) return true
    if (!holds(await this.readRel(rel))) { this.oracleSeen.delete(id); return false }
    if (key === null) this.oracleSeen.delete(id)
    else this.oracleSeen.set(id, key)
    return true
  }

  // ---- the oracle and the sources (S2-1, S2-3, S3-3) -----------------------------------------------

  private async readRel(rel: string): Promise<string | null> {
    return this.deps.files.read(join(this.workspace, rel))
  }

  /**
   * Hash the carried test files, and the test definitions inside in-place unit files (once). With
   * `announce` (recorded after the approval note, startUnits) its digest goes into a run record too;
   * at the approval the approval note carries it. Never while the campaign is held (R2-1: never re-recorded).
   */
  async recordOracle(announce = false): Promise<void> {
    if (this.held) return
    if (this.integrity.tests !== null || this.readOnly) return
    this.integrity = this.withOracle(await this.computeOracle())
    this.oracleSeen.clear()
    this.reach = null
    // The record first, then the file: a crash between them is an interrupted write the next load
    // finishes (`finishOracleWrite`), never a hold.
    if (announce) this.announceOracle()
    await this.saveIntegrity()
    // Said once, where the list is taken: what a partial list still checks and what it cannot.
    if (this.integrity.partial === true) this.deps.host.card(this.session, ORACLE_PARTIAL_TEXT)
  }

  /**
   * The oracle as the workspace gives it now: carried test hashes, in-place inline test texts, runner
   * configuration hashes. The carried tests are the index's test files and (R3-4 of pass 5) every
   * file under a test folder: fixtures, snapshots, expected outputs and mocks decide what a test
   * checks as much as its code does, whatever their language.
   */
  private async computeOracle(): Promise<Pick<Integrity, 'tests' | 'inline' | 'config' | 'partial'>> {
    const index = await this.loadIndex()
    const tests: Record<string, string> = {}
    const inline: Record<string, string[]> = {}
    if (index !== null) {
      for (const file of index.files) if (file.test) tests[file.file] = textHash(await this.readRel(file.file))
      if (this.adapter.id === 'refactor:in-place' && this.plan !== null) {
        for (const file of new Set(this.plan.units.flatMap(u => u.files))) {
          const text = await this.readRel(file)
          if (text === null) continue
          const texts = index.definitions
            .filter(d => d.file === file && isTestDefinition(d))
            .map(d => text.slice(d.startIndex, d.endIndex))
            .filter(t => t.trim() !== '')
            .map(t => t.slice(0, 20_000))
          if (texts.length > 0) inline[file] = texts
        }
      }
    }
    let n = Object.keys(tests).length
    const paths = await this.listWorkspace(true)
    // The list is partial when the listing itself was cut short, or when it stops at the cap with
    // files left: the added-file check cannot tell a new file from one never recorded.
    let partial = this.listed?.truncated === true
    for (const rel of paths) {
      if (tests[rel] !== undefined || !inTestFolder(rel) || this.codeFile(rel) !== null) continue
      if (n >= this.testFileCap) { partial = true; break }
      tests[rel] = textHash(await this.readRel(rel))
      n++
    }
    // R2-4: the test runner configuration is part of the oracle of a test-suite campaign.
    const config: Record<string, string> = {}
    if (this.adapter.harness === 'test-suite') {
      for (const file of runnerConfigFiles(paths)) config[file] = runnerConfigHash(file, await this.readRel(file))
    }
    return partial ? { tests, inline, config, partial: true } : { tests, inline, config }
  }

  /** The integrity record with a newly computed oracle (the partial mark is the new one, never an old one). */
  private withOracle(computed: Pick<Integrity, 'tests' | 'inline' | 'config' | 'partial'>): Integrity {
    const next: Integrity = { ...this.integrity, ...computed }
    if (computed.partial !== true) delete next.partial
    return next
  }

  /** The carried test files (empty until the design approval recorded them). */
  testFiles(): string[] { return Object.keys(this.integrity.tests ?? {}) }

  /** Is this workspace-relative path test runner configuration the oracle covers (test-suite campaigns after approval, R2-4)? */
  isRunnerConfig(rel: string): boolean {
    if (this.adapter.harness !== 'test-suite' || this.integrity.config === null) return false
    const p = rel.replace(/\\/gu, '/')
    return runnerConfigFiles([p]).length === 1 || Object.keys(this.integrity.config).some(f => f.toLowerCase() === p.toLowerCase())
  }

  /**
   * What changed in the oracle since the design approval, or null. It runs at every equivalence, so
   * a file whose size and modification time did not move since it last matched is not read again and
   * the workspace list is the one kept for two seconds; `full` (the entry into integration, the done
   * check) lists afresh and reads and hashes every file.
   */
  async oracleProblem(full = false): Promise<string | null> {
    const tests = this.integrity.tests
    for (const [file, hash] of Object.entries(tests ?? {})) {
      if (!await this.oracleFileHolds('test', file, hash, full, text => textHash(text) === hash)) return `the carried test ${file} changed after the design approval`
    }
    const suitePair = this.integrity.config !== null && this.adapter.harness === 'test-suite'
    const paths = tests !== null || suitePair ? await this.listWorkspace(full) : []
    // A list that was capped or cut short at the approval (or a listing cut short now) cannot tell an
    // added file from one never recorded: no false hold that Check again could never lift. The same
    // holds for the runner configuration files below (they come from the same listing).
    const wholeList = this.integrity.partial !== true && this.listed?.truncated !== true
    if (tests !== null && wholeList) {
      // R3-4: a test, a mock or a code file added under a test folder changes what the tests check.
      // Data a test run writes itself (snapshots, outputs) is not code and is left alone.
      const added = paths.find(rel => tests[rel] === undefined && inTestFolder(rel) && !inRunnerOutput(rel)
        && (langOf(rel) !== null || /(?:^|\/)(?:__mocks__|mocks)\//iu.test(rel)) && this.codeFile(rel) === null)
      if (added !== undefined) return `the test file ${added} was added after the design approval`
    }
    for (const [file, texts] of Object.entries(this.integrity.inline ?? {})) {
      const recorded = `${texts.length}:${texts.reduce((sum, t) => sum + t.length, 0)}`
      if (!await this.oracleFileHolds('inline', file, recorded, full, text => !texts.some(t => !(text ?? '').includes(t)))) return `a test inside ${file} changed after the design approval`
    }
    const config = this.integrity.config
    if (config !== null && this.adapter.harness === 'test-suite') {
      for (const [file, hash] of Object.entries(config)) {
        if (!await this.oracleFileHolds('config', file, hash, full, text => runnerConfigHash(file, text) === hash)) return `the test runner configuration ${file} changed after the design approval`
      }
      // Recorded configuration files are hashed above and the guard denies tool writes to any runner
      // configuration by name; only the added-file check needs a whole list.
      const added = wholeList ? runnerConfigFiles(paths).find(file => config[file] === undefined) : undefined
      if (added !== undefined) return `the test runner configuration ${added} was added after the design approval`
    }
    return null
  }

  /**
   * The oracle is checked wherever the engine is about to rely on it (R3-3): a unit's equivalence, a
   * re-check, the entry into integration, `campaign_run` test, a report of integration and the done
   * check. A change is nobody's failed attempt: the campaign is held with the integrity stop (card,
   * Check again) and the message is returned; null when the oracle is as approved.
   */
  async oracleHold(full = false): Promise<string | null> {
    if (this.readOnly) return null
    if (this.held) return this.hostFields.stop?.message ?? heldText('the approved checks')
    if (!this.record.design.approved || this.integrity.tests === null) return null
    const problem = await this.oracleProblem(full)
    if (problem === null) return null
    const message = oracleHeldText(problem)
    this.setHost({ stop: { code: 'integrity', message } })
    this.claiming = false
    this.cancelWake()
    await this.save()
    this.deps.logger.warn(`campaign ${this.id}: held, ${problem}`)
    this.deps.host.card(this.session, message)
    this.touch()
    return message
  }

  /**
   * Units whose source changed since they were planned or last captured (B.5): a planned source
   * file whose hash moved is indexed again on its own and each definition of the unit is compared
   * by kind and name; units of an untouched file are not read twice. An in-place refactor edits its
   * sources by design, so it has no staleness by source.
   */
  async changedSources(units: readonly PlanUnit[]): Promise<Map<string, SourceSeen>> {
    const out = new Map<string, SourceSeen>()
    if (this.adapter.id === 'refactor:in-place' || units.length === 0) return out
    const index = await this.loadIndex()
    if (index === null) return out
    const indexed = new Map(index.files.map(f => [f.file, f.hash]))
    const defsById = new Map(index.definitions.map(d => [d.id, d]))
    const texts = new Map<string, string | null>()
    const fresh = new Map<string, Map<string, string> | null>()
    const textOfFile = async (file: string): Promise<string | null> => {
      if (!texts.has(file)) texts.set(file, await this.readRel(file))
      return texts.get(file) ?? null
    }
    const defsOf = async (file: string): Promise<Map<string, string> | null> => {
      if (fresh.has(file)) return fresh.get(file) ?? null
      const text = await textOfFile(file)
      let map: Map<string, string> | null = null
      if (text !== null) {
        const again = await buildIndex([{ path: file, text }], { root: this.workspace, ...this.deps.ladder }).catch(() => null)
        if (again !== null) map = new Map(again.definitions.map(d => [`${d.kind}:${d.qualified}`, d.hash]))
      }
      fresh.set(file, map)
      return map
    }
    // R3-7: a pair that cuts one unit per file (js->ts) compares whole files, and so does any unit
    // with no definition (a re-export index, constants): a top-level edit makes it stale.
    const fileScope = this.adapter.planOptions?.unitScope === 'file'
    for (const unit of units) {
      if (unit.kind !== 'body') continue
      const seen = this.integrity.seen[unit.id]
      const state = this.stateOf(unit.id)
      const settled = state === 'verified' || state === 'integrated'
      const whole = fileScope || unit.defs.length === 0
      const files: Record<string, string> = {}
      let changed = false
      let any = false
      for (const file of unit.files) {
        const text = await textOfFile(file)
        const known = seen?.files[file] ?? indexed.get(file)
        // R3-12 g: the original of a verified unit that was removed (the integrator deletes the
        // `.js` beside its `.ts`) is not a changed source: there is nothing to translate again from.
        if (text === null && settled) { if (known !== undefined) files[file] = known; continue }
        const current = text === null ? textHash(null) : sha256(text)
        files[file] = current
        if (current === known) continue
        any = true
        if (whole) { changed = true; continue }
        const now = await defsOf(file)
        for (const id of unit.defs) {
          const def = defsById.get(id)
          if (def === undefined || def.file !== file) continue
          const key = `${def.kind}:${def.qualified}`
          if (now === null || now.get(key) !== (seen?.defs[key] ?? def.hash)) { changed = true; break }
        }
        if (changed) break
      }
      if (!any) continue
      if (!changed) {
        // The file moved but not this unit's definitions: remember the file so it is not indexed again
        // (merged into the record as it is now: the reads above awaited, and a stale mark may have moved it).
        const latest = this.integrity.seen[unit.id]
        this.integrity = { ...this.integrity, seen: { ...this.integrity.seen, [unit.id]: { files: { ...latest?.files, ...files }, defs: latest?.defs ?? {} } } }
        continue
      }
      // A unit compared by its whole files keeps no definition hashes (its recorded hash is its files').
      const defs: Record<string, string> = {}
      for (const id of whole ? [] : unit.defs) {
        const def = defsById.get(id)
        if (def === undefined) continue
        const key = `${def.kind}:${def.qualified}`
        const now = await defsOf(def.file)
        const hash = now?.get(key)
        if (hash !== undefined) defs[key] = hash
      }
      out.set(unit.id, { files, defs })
    }
    return out
  }

  /**
   * Mark changed units stale (B.5, `staleEvents`) except those in flight (their own equivalence
   * step finds it). Returns how many were marked.
   */
  async checkSources(only: readonly PlanUnit[] | null = null): Promise<number> {
    if (this.plan === null || this.fold === null || this.readOnly) return 0
    const units = only ?? this.plan.units.filter(u => u.kind === 'body')
    const changed = await this.changedSources(units.filter(u => !this.running.has(u.id)))
    if (changed.size === 0) { await this.saveIntegrity(); return 0 }
    const planned = new Map<string, string>()
    const current = new Map<string, string>()
    for (const unit of units) {
      const was = this.record.plan?.hashes[unit.id] ?? unit.hash
      planned.set(unit.id, was)
      const seen = changed.get(unit.id)
      current.set(unit.id, seen === undefined ? was : seenHash(seen))
    }
    const events = staleEvents(this.fold, planned, current, iso(this.deps.now()))
    let marked = 0
    for (const event of events) {
      const seen = changed.get(event.unit)
      if (seen === undefined) continue
      if (await this.markStale(event.unit, seen, event.note ?? 'The source changed after this unit was planned')) marked++
    }
    // Queued units only move their recorded source (they capture from the new one anyway).
    for (const [unit, seen] of changed) {
      if (this.stateOf(unit) === 'queued') this.integrity = { ...this.integrity, seen: { ...this.integrity.seen, [unit]: seen } }
    }
    await this.saveIntegrity()
    if (marked > 0 && this.approved) {
      // Pass 5 R4-6: the source changed after the approval (the person edited it, or a tool the guard
      // could not see): said once on a card and counted in report.md, never silent.
      const names = events.filter(e => this.stateOf(e.unit) === 'stale').map(e => e.unit).slice(0, 4)
      this.setHost({ staleAfterApproval: this.hostFields.staleAfterApproval + marked })
      this.saveLater()
      this.deps.host.card(this.session, clip(`${SOURCE_CHANGED_LEAD} ${plural(marked, 'unit')} (${names.join(', ')}${marked > names.length ? ', ...' : ''}); ${marked === 1 ? 'it is' : 'they are'} captured and translated again from the changed source.`, 400))
    }
    return marked
  }

  /**
   * Pass 5 R4-6: may an agent's tool write this planned source file now? Not from the approval to
   * done or a stop (nobody changes the source tree), except a js->ts original whose units are all
   * integrated during integration (the integrator removes it). A refactor in place edits its source.
   */
  sourceFrozen(rel: string): boolean {
    if (!this.approved || this.adapter.id === 'refactor:in-place') return false
    if (this.stage !== 'design' && this.stage !== 'running' && this.stage !== 'integrating') return false
    if (this.stage === 'integrating' && this.adapter.id === 'js->ts') {
      const key = fileKey(rel)
      const units = (this.plan?.units ?? []).filter(u => u.files.some(f => fileKey(f) === key))
      if (units.length > 0 && units.every(u => this.stateOf(u.id) === 'integrated')) return false
    }
    return true
  }

  /** One unit goes stale: recaptured from the new source, its golden hash dropped. */
  private async markStale(id: string, seen: SourceSeen, note: string): Promise<boolean> {
    const rec = this.fold?.units.get(id)
    if (rec === undefined || !canMove(rec.state, 'stale')) return false
    await this.recordEvent({ ts: iso(this.deps.now()), unit: id, from: rec.state, to: 'stale', actor: 'engine', attempt: rec.attempt, note: clip(note, 400), evidenceRef: rec.evidenceRef })
    const golden = { ...this.integrity.golden }
    delete golden[id]
    const targets = { ...this.integrity.targets }
    delete targets[id]
    this.checked.delete(id)
    this.integrity = { ...this.integrity, golden, targets, seen: { ...this.integrity.seen, [id]: seen } }
    if (this.record.plan !== null) {
      const hash = seenHash(seen)
      this.record = { ...this.record, plan: { ...this.record.plan, hashes: { ...this.record.plan.hashes, [id]: hash } } }
      this.saveLater()
    }
    await this.saveIntegrity()
    return true
  }

  // ---- the unit loop ------------------------------------------------------------------------------

  networkPolicy(): NetworkPolicy {
    const n = this.design?.network
    const ready = n?.offlineFirst ?? false
    return { approved: this.approved, choice: this.record.design.network, ecosystem: this.adapter.ecosystem, ready }
  }

  /** Start the per-unit loop (stage running). Returns a problem sentence when it cannot. */
  async startUnits(agent: AgentLike): Promise<string | null> {
    if (this.readOnly) return 'This campaign runs in another session.'
    if (!this.approved) return 'No build runs before the campaign design is approved.'
    if (this.held) return this.hostFields.stop?.message ?? heldText('the approved checks')
    if (this.plan === null || this.fold === null) return 'The campaign has no plan yet.'
    const report = this.record.toolchain ?? await this.probe()
    if (!report.ok) {
      const text = missingTargetText(report)
      this.setHost({ stop: { code: 'toolchain', message: text } })
      this.deps.goal.holdForToolchain(agent, `The target toolchain is missing: ${report.missing.filter(m => m.role === 'target').map(m => m.name).join(', ')}`)
      await this.save()
      this.touch()
      return text
    }
    if (this.deps.subagents === null) {
      this.setHost({ stop: { code: 'agents', message: 'The subagent service is not available, so units cannot be translated.' } })
      await this.save()
      this.touch()
      return 'The subagent service is not available.'
    }
    this.setHost({ stop: null })
    this.baselineFailures = 0
    await this.recordOracle(true)
    await ensureCacheIgnore(this.workspace, this.deps.files.fs)
    // R3-8: a project file the engine cannot write and no role may edit stops the start with a card.
    const setup = await this.scaffold()
    if (setup !== null) {
      this.setHost({ stop: { code: 'setup', message: setup } })
      await this.save()
      this.touch()
      return setup
    }
    await this.install()
    // R2-4: the carried suite on the untranslated code, once: every later run must reach its count.
    await this.ensureSuiteBaseline()
    this.record = { ...this.record, stage: 'running' }
    await this.save()
    this.claiming = !this.pausedByPerson
    // A design gate of the campaign's own that is still up (an approval read back from the records) is lifted first.
    this.deps.goal.releaseDesignGate(agent)
    this.deps.goal.holdForEngine(agent, ENGINE_MESSAGES.inFlight(this.live.size))
    this.noteProgress()
    this.touch()
    this.pump()
    return null
  }

  /**
   * Project files the pair needs before the first build, when missing (S2-7, R3-8: the Cargo
   * manifest and crate root, `go.mod`, `tsconfig.json`), written inside the target root. The adapter
   * gets the plan's modules and the workspace folder name. Empty stand-ins for planned target files
   * (`placeholder`) get one card together and count as "not translated yet" like a skeleton stub.
   * Returns a problem when a project file that already exists (never replaced) does not name a
   * planned module, since no role may edit it; null otherwise.
   */
  private async scaffold(): Promise<string | null> {
    const make = this.adapter.scaffold
    if (make === undefined || this.plan === null) return null
    const existing = (await this.deps.files.list(this.workspace)).map(p => p.replace(/\\/gu, '/'))
    const input = {
      targetRoot: this.record.targetRoot, sourceFiles: [...new Set(this.plan.units.flatMap(u => u.files))], existing,
      modules: this.plan.modules.map(m => ({ name: m.name, files: m.files })), name: basename(this.workspace),
    }
    const files = make.call(this.adapter, input)
    const root = this.record.targetRoot === '.' ? '' : `${this.record.targetRoot.replace(/\/+$/u, '')}/`
    // Every project file the pair wants, existing or not: they are part of the target tree (integration
    // is accepted only for the tree the last whole build ran on), and an existing crate root is checked.
    const wanted = make.call(this.adapter, { ...input, existing: [] }).filter(file => file.placeholder !== true)
    const project = wanted.map(file => `${root}${file.path}`.replace(/\\/gu, '/'))
    if (project.join('\n') !== this.hostFields.projectFiles.join('\n')) { this.setHost({ projectFiles: project.slice(0, 50) }); this.saveLater() }
    const config = { ...this.integrity.config ?? {} }
    let configChanged = false
    const skeletons: Record<string, string> = {}
    const placeholders: string[] = []
    for (const file of files) {
      const rel = `${root}${file.path}`.replace(/\\/gu, '/')
      await writeInside(this.deps.files, this.workspace, rel, file.text)
      if (file.placeholder === true) {
        placeholders.push(rel)
        skeletons[rel] = textHash(file.text)
        continue
      }
      this.deps.host.card(this.session, clip(`Added ${rel}: ${file.why}`, 400))
      // A runner configuration file the engine itself added is part of the approved oracle (R2-4).
      if (this.integrity.config !== null && this.adapter.harness === 'test-suite' && RUNNER_CONFIG.test(rel)) { config[rel] = runnerConfigHash(rel, file.text); configChanged = true }
    }
    if (placeholders.length > 0) {
      this.deps.host.card(this.session, clip(`Added ${plural(placeholders.length, 'empty module file')} under ${root === '' ? 'the workspace' : root} (${placeholders.slice(0, 3).join(', ')}${placeholders.length > 3 ? ', ...' : ''}): each is written over by the unit that owns it.`, 400))
      this.integrity = { ...this.integrity, skeleton: { ...this.integrity.skeleton, ...skeletons } }
      await this.saveIntegrity()
    }
    // R3-8 (e): a crate root that was already there and lacks the `mod` line of a planned module.
    const written = new Set(files.map(file => file.path))
    for (const file of wanted) {
      if (written.has(file.path) || !/(?:^|\/)lib\.rs$/u.test(file.path)) continue
      const have = await this.readRel(`${root}${file.path}`) ?? ''
      for (const m of file.text.matchAll(/^\s*(?:pub(?:\([a-z]+\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/gmu)) {
        if (!new RegExp(`(?:^|[^A-Za-z0-9_])mod\\s+${m[1]!}\\s*[;{]`, 'u').test(have)) {
          return clip(`${root}${file.path} does not name the module ${m[1]!} (a line "pub mod ${m[1]!};"), so the translated module would never be compiled, and no campaign agent may edit that file. Add the line, then check again.`, 400)
        }
      }
    }
    if (configChanged) {
      this.integrity = { ...this.integrity, config }
      // The digest the next load compares with (R2-1) includes the added configuration. The record
      // first, then the file: a crash between them is finished at the next load (`finishOracleWrite`).
      this.announceOracle()
      await this.saveIntegrity()
    }
    return null
  }

  /** The adapter's dependency install, once, before the first build (offline first, never over installed packages). */
  private async install(): Promise<void> {
    const policy = this.networkPolicy()
    const ctx = this.buildContext(policy.ready || policy.choice === 'offline-only' ? 'offline' : 'fetch')
    const spec = this.adapter.install(ctx)
    if (spec === null) return
    const signal = this.abort.signal
    const out = await this.deps.lock.run(this.targetFolder(), () => this.exec(spec, this.session, signal))
    if (signal.aborted) return
    if (spec.network === 'fetch' && this.adapter.ecosystem !== null) {
      this.setHost({ network: [...this.hostFields.network, fetchRecord(this.adapter.ecosystem, spec.argv, iso(this.deps.now()))].slice(-50) })
    }
    if (out.code !== 0) this.deps.logger.warn(`campaign install failed (exit ${String(out.code)}); builds will report what is missing`)
  }

  buildContext(network: 'offline' | 'fetch', files?: string[]): Parameters<PairAdapter['build']>[0] {
    const n = this.design?.network
    const evidence = this.adapter.ecosystem === null ? { lock: null, vendor: null } : n !== undefined ? { lock: n.lock, vendor: n.vendor } : offlineEvidence(this.adapter.ecosystem, [])
    return { workspace: this.workspace, sourceRoot: this.record.roots[0] ?? '.', targetRoot: this.record.targetRoot, network, lock: evidence.lock, vendor: evidence.vendor, ...files === undefined ? {} : { files } }
  }

  /** The target folder (the build lock's key). */
  targetFolder(): string { return join(this.workspace, this.record.targetRoot) }

  /** Run one adapter command inside the given session's confinement. */
  private async exec(spec: Pick<CommandSpec, 'argv' | 'cwd' | 'env' | 'timeoutMs'>, session: SessionLike, signal: AbortSignal): Promise<RunResult> {
    this.execs++
    try {
      // Pass 5 R4-8: a confined build, test or harness run never writes the campaign's own records.
      return await this.deps.runner.run({ argv: spec.argv, cwd: spec.cwd, env: spec.env, session, timeoutMs: spec.timeoutMs, signal, readOnly: [campaignsFolder(this.workspace)] })
    } finally {
      this.execs--
      this.noteProgress()
    }
  }

  // ---- a unit loop that does not advance (L6) ---------------------------------------------------------

  /** The unit loop advanced (or was told to go on): the stall clock starts again. */
  private noteProgress(): void {
    this.lastProgress = this.deps.now()
    if (this.stallSaid) { this.stallSaid = false; this.touch() }
    this.cancelStallTimer()
    if (this.record.stage !== 'running' || this.readOnly) return
    // One rebuild when the stall would be due; the card itself is computed when the body is built.
    this.stallTimer = this.timer(() => {
      this.stallTimer = null
      const why = this.stallReason()
      if (why === null || this.stallSaid) return
      this.stallSaid = true
      this.deps.logger.warn(`campaign ${this.id}: no unit advanced and no role agent ran for ${String(Math.round(STALL_CARD_MS / 60_000))} minutes with ${String(this.unsettled())} units left: ${why}`)
      this.touch()
    }, STALL_CARD_MS)
  }

  private cancelStallTimer(): void {
    const cancel = this.stallTimer
    this.stallTimer = null
    cancel?.()
  }

  /** Units neither verified, integrated nor parked. */
  private unsettled(): number {
    return (this.plan?.units ?? []).filter(u => { const state = this.stateOf(u.id); return state !== 'verified' && state !== 'integrated' && state !== 'parked' }).length
  }

  /**
   * Why the unit loop does not advance (L6), or null when it does or has nothing to do: the stage is
   * running, units are left, no role agent and no build or test runs, and nothing happened for
   * STALL_CARD_MS. The Now card shows it as a problem (never as healthy work) with Check again, and
   * the host log names it once. A person's pause, a stop with its own card and the wait for an agent
   * slot (its own card) are not stalls.
   */
  stallReason(): string | null {
    if (this.record.stage !== 'running' || this.readOnly || this.pausedByPerson || this.hostFields.stop !== null) return null
    if (this.plan === null || this.workers.size > 0 || this.execs > 0 || this.baselineJob !== null) return null
    const now = this.deps.now()
    if (now - this.lastProgress < STALL_CARD_MS) return null
    if (this.slotWaitSince !== null && now - this.slotWaitSince >= SLOT_WAIT_CARD_MS) return null
    if (this.allSettled()) return null
    if (!this.consentKnown) return 'The records of this session could not be read, so the design approval is not confirmed and no unit is claimed.'
    if (!this.record.design.approved) return 'The campaign design is not approved, so no unit is claimed.'
    const agent = this.rootAgent()
    if (agent === undefined) return 'The session of this campaign is not open, so no agent can be started.'
    if (this.deps.goal.awaitingAdmission(agent)) return 'A decision round of the orchestrator has not started, and the engine waits for it before it claims the next unit.'
    if (this.needsBaseline()) return 'The carried tests have not been measured on the untranslated code yet, and no unit is claimed before that.'
    if (!this.claiming) return 'The engine is not claiming units.'
    if (this.running.size > 0) return `${plural(this.running.size, 'unit')} ${this.running.size === 1 ? 'is' : 'are'} claimed, but no agent has started for ${this.running.size === 1 ? 'it' : 'them'}.`
    if (this.notBefore.size > 0) return 'Units wait to be tried again after a failure.'
    return 'No unit can be claimed: the units left wait on units that are neither verified nor parked.'
  }

  /**
   * "Check again" on a unit loop that does not advance, or a running record of the run while the
   * engine claims nothing (L6: a restart while the run waited for a person left the engine idle for
   * good): claim again, without a goal resume. Never over a pause, a stop or a hold.
   */
  nudge(): void {
    if (this.record.stage !== 'running' || this.readOnly || this.pausedByPerson || this.hostFields.stop !== null || !this.approved) return
    this.claiming = true
    this.notBefore.clear()
    this.noteProgress()
    this.pump()
  }

  /** Units by id. */
  unit(id: string): PlanUnit | undefined { return this.planData()?.byId.get(id) }

  /**
   * The unit at a wafer index: its position in the snapshot's unit string (`waferOrder`, the
   * index a wafer cell and `campaign.active[].index` carry). Body units only, as the wafer.
   */
  unitAt(index: number): PlanUnit | undefined {
    const data = this.planData()
    if (data === null || !Number.isSafeInteger(index) || index < 0) return undefined
    const wafer = (data.wafer ??= waferOrder(data.plan))
    return wafer[index]
  }

  /**
   * A unit by the key the pane fetches evidence with (facts.ts `evidenceId`): the unit id, or a
   * decimal wafer index for a cell that carries no id in the snapshot. An id always wins.
   */
  unitByKey(key: string): PlanUnit | undefined {
    const byId = this.unit(key)
    if (byId !== undefined || !INDEX_KEY.test(key)) return byId
    return this.unitAt(Number(key))
  }

  stateOf(id: string): UnitState { return this.fold?.units.get(id)?.state ?? 'queued' }

  /** The unit's target files, workspace-relative. */
  targetsOf(unit: PlanUnit): string[] {
    const cache = this.planData()?.targets
    const hit = cache?.get(unit.id)
    if (hit !== undefined) return hit
    const root = this.record.targetRoot === '.' ? '' : `${this.record.targetRoot.replace(/\/+$/u, '')}/`
    const sources = unit.files.filter(f => !/\.(h|hh|hpp|hxx)$/u.test(f))
    const out = [...new Set((sources.length > 0 ? sources : unit.files).map(f => `${root}${this.adapter.targetPath(unit.module, f)}`))]
    cache?.set(unit.id, out)
    return out
  }

  scopeContext(unit: PlanUnit | undefined): ScopeContext {
    const all = this.plan?.units.flatMap(u => this.targetsOf(u)) ?? []
    return {
      workspace: this.workspace, campaignDir: this.relDir, targetRoot: this.record.targetRoot, sourceRoots: this.record.roots,
      sourceFiles: [...new Set(this.plan?.units.flatMap(u => u.files) ?? [])],
      unitTargets: unit === undefined ? [] : this.targetsOf(unit), allTargets: all, unit: unit?.id ?? null,
      inPlace: this.adapter.id === 'refactor:in-place', testFiles: this.testFiles(),
    }
  }

  /** May this unit be claimed now: not finished, not in flight, past its backoff, every dependency verified or parked. */
  private claimable(unit: PlanUnit, now: number): boolean {
    if (this.running.has(unit.id)) return false
    const state = this.stateOf(unit.id)
    if (state === 'verified' || state === 'integrated' || state === 'parked') return false
    const wait = this.notBefore.get(unit.id)
    if (wait !== undefined) {
      if (wait > now) return false
      this.notBefore.delete(unit.id)
    }
    return this.depsSettled(unit)
  }

  private depsSettled(unit: PlanUnit): boolean {
    return unit.deps.every(dep => { const s = this.stateOf(dep); return s === 'verified' || s === 'integrated' || s === 'parked' })
  }

  /**
   * May this unit's capture start ahead of its dependencies (L5-aw1 pace): a queued or stale body
   * unit whose dependencies are still open. The capture is the longest step and needs only the
   * source and the skeletons; translation, the checks and the review stay behind the dependencies.
   */
  private captureAheadReady(unit: PlanUnit, now: number): boolean {
    if (unit.kind !== 'body' || this.running.has(unit.id) || this.cascading.has(unit.id)) return false
    const state = this.stateOf(unit.id)
    if (state !== 'queued' && state !== 'stale') return false
    const wait = this.notBefore.get(unit.id)
    if (wait !== undefined && wait > now) return false
    return !this.depsSettled(unit)
  }

  /**
   * How many units run at once: `campaignWorkers` (at most 8), and never more than the subagent
   * pool leaves after the root's own live agents (P3-6: the pool is shared by the root and every child).
   */
  capacity(): number {
    const wanted = Math.min(8, Math.max(1, this.deps.host.settings().campaignWorkers))
    const others = (this.deps.host.liveOf(this.session).team?.live ?? []).filter(tag => !isCampaignRole(tag.role)).length
    // P3R2-5: the root's own agents may hold the whole pool; then nothing is claimed until one ends.
    return Math.max(0, Math.min(wanted, SUBAGENT_POOL - others))
  }

  /**
   * Units wait for an agent slot with no role agent of the campaign running (P3R2-5): the time it
   * started, kept until a role agent starts. After SLOT_WAIT_CARD_MS the Now card says so.
   */
  private noteSlotWait(waiting: boolean): void {
    if (!waiting || this.workers.size > 0) {
      if (this.slotWaitSince !== null) { this.slotWaitSince = null; this.cancelSlotTimer(); this.touch() }
      return
    }
    if (this.slotWaitSince !== null) return
    const since = this.deps.now()
    this.slotWaitSince = since
    // One rebuild when the card is due (the card itself is computed when the body is built).
    this.slotTimer = this.timer(() => { this.slotTimer = null; this.touch() }, SLOT_WAIT_CARD_MS)
  }

  private cancelSlotTimer(): void {
    const cancel = this.slotTimer
    this.slotTimer = null
    cancel?.()
  }

  /** No agent slot was free for SLOT_WAIT_CARD_MS while units wait and no role agent runs (the Now card's problem). */
  slotStarved(): boolean {
    return this.slotWaitSince !== null && this.workers.size === 0 && this.stage === 'running' && !this.isPaused && this.deps.now() - this.slotWaitSince >= SLOT_WAIT_CARD_MS
  }

  /**
   * Claim units up to capacity, plan order (skeletons first, leaves first). Units whose target
   * files no running unit shares go first; a unit that shares one is claimed after them and waits
   * for the file at its translate step (its capture runs meanwhile). While a decision round waits
   * for admission nothing new is claimed: the round driver waits for the root's children, and the
   * engine's role agents are among them (B.4a).
   */
  pump(): void {
    if (!this.claiming || this.stage !== 'running' || this.readOnly || !this.approved || this.held) return
    const data = this.planData()
    if (data === null) return
    const agent = this.rootAgent()
    if (agent !== undefined && this.deps.goal.awaitingAdmission(agent)) return
    // R2-7: a test-suite campaign claims nothing before the carried suite was measured on the untranslated code.
    if (this.needsBaseline()) { this.measureBaselineLater(); return }
    const capacity = this.capacity()
    const now = this.deps.now()
    if (capacity === 0) {
      // P3R2-5: no slot at all; an end record of one of the root's agents pumps again (host.onEvent).
      this.noteSlotWait(this.running.size === 0 && data.order.some(unit => this.claimable(unit, now)))
      this.scheduleWake(now)
      return
    }
    const busy = new Set<string>()
    for (const id of this.running.keys()) {
      const unit = data.byId.get(id)
      if (unit !== undefined) for (const target of this.targetsOf(unit)) busy.add(target)
    }
    this.parkWaiting(data)
    const later: PlanUnit[] = []
    for (const unit of data.order) {
      if (this.running.size >= capacity) break
      if (this.cascading.has(unit.id) || !this.claimable(unit, now)) continue
      const targets = this.targetsOf(unit)
      if (targets.some(t => busy.has(t))) {
        if (later.length < capacity) later.push(unit)
        continue
      }
      for (const target of targets) busy.add(target)
      this.claim(unit)
    }
    for (const unit of later) {
      if (this.running.size >= capacity) break
      this.claim(unit)
    }
    // L5-aw1 pace: free slots capture ahead, plan order, once every skeleton is written (a capture
    // reads the skeleton its target harness runs against). Nothing to capture by execution: nothing ahead.
    if (this.running.size < capacity && this.adapter.harness !== 'test-suite' && !this.noSourceToolchain()) {
      const settled = (u: PlanUnit): boolean => { const st = this.stateOf(u.id); return st === 'verified' || st === 'integrated' }
      const skeletons = data.order.filter(u => u.kind === 'skeleton')
      if (skeletons.every(u => settled(u) || this.stateOf(u.id) === 'parked')) {
        const closed = new Set(skeletons.filter(u => !settled(u)).map(u => u.module))
        for (const unit of data.order) {
          if (this.running.size >= capacity) break
          if (closed.has(unit.module) || !this.captureAheadReady(unit, now)) continue
          this.ahead.add(unit.id)
          this.claim(unit)
        }
      }
    }
    if (this.running.size === 0 && this.allSettled()) { this.integrateLater(); return }
    this.scheduleWake(now)
    this.checkStalled()
  }

  /** Pump again when the earliest backoff ends (one timer). */
  private scheduleWake(now: number): void {
    let earliest = Number.POSITIVE_INFINITY
    for (const [id, at] of this.notBefore) {
      const s = this.stateOf(id)
      if (s === 'verified' || s === 'integrated' || s === 'parked') { this.notBefore.delete(id); continue }
      if (at < earliest) earliest = at
    }
    if (!Number.isFinite(earliest)) { this.cancelWake(); return }
    if (this.wake !== null && this.wake.at <= earliest) return
    this.cancelWake()
    const at = earliest
    let fired = false
    const cancel = this.timer(() => {
      fired = true
      if (this.wake?.at === at) this.wake = null
      this.pump()
    }, Math.max(0, at - now))
    // A timer that fired at once is done: only a pending one is kept.
    if (!fired) this.wake = { at, cancel }
  }

  private cancelWake(): void {
    const wake = this.wake
    this.wake = null
    wake?.cancel()
  }

  private claim(unit: PlanUnit): void {
    const job = this.driveOne(unit, this.generation)
      .catch(error => this.deps.logger.warn(`campaign unit ${unit.id}: ${String(error)}`))
      .finally(() => {
        this.running.delete(unit.id)
        this.ahead.delete(unit.id)
        this.live.delete(unit.id)
        this.targets.release(unit.id)
        this.afterUnit(unit)
      })
    this.running.set(unit.id, job)
  }

  private integrateLater(): void {
    void this.enterIntegration().catch(error => this.deps.logger.warn(`campaign: entering integration failed: ${String(error)}`))
  }

  /** After a unit's drive: a settled module is re-checked and linted first, then the triggers and the next claims. */
  private afterUnit(unit: PlanUnit): void {
    this.touch()
    if (this.stage !== 'running') return
    const next = (): void => {
      const agent = this.rootAgent()
      if (agent !== undefined && this.stage === 'running') this.triggers(agent, unit.module)
      if (this.stage === 'running' && this.claiming) this.pump()
      if (this.stage === 'running' && this.allSettled() && this.running.size === 0) this.integrateLater()
    }
    if (!this.moduleSettled(unit.module)) { next(); return }
    void this.settleModule(unit.module).catch(error => this.deps.logger.warn(`campaign: checking module ${unit.module} failed: ${String(error)}`)).finally(next)
  }

  allSettled(): boolean {
    if (this.plan === null) return false
    return this.plan.units.every(u => { const s = this.stateOf(u.id); return s === 'verified' || s === 'integrated' || s === 'parked' })
  }

  private moduleSettled(module: string): boolean {
    return this.plan?.units.filter(u => u.module === module).every(u => !this.running.has(u.id) && ['verified', 'integrated', 'parked'].includes(this.stateOf(u.id))) ?? false
  }

  /**
   * A module whose units all settled: verified units whose target files moved since their check
   * (a later unit of a shared file, or a parked unit's last attempt, rewrote them) are checked
   * again by the engine (S2-3), then the module is linted once (S2-4).
   */
  private async settleModule(module: string): Promise<void> {
    if (this.plan === null || this.settling.has(module) || this.readOnly) return
    this.settling.add(module)
    try {
      const verified = this.plan.units.filter(u => u.module === module && u.kind === 'body' && ['verified', 'integrated'].includes(this.stateOf(u.id)))
      const moved: PlanUnit[] = []
      for (const unit of verified) if (await this.targetsMoved(unit)) moved.push(unit)
      if (moved.length > 0) await this.recheck(moved)
      await this.lintModule(module)
    } finally {
      this.settling.delete(module)
    }
  }

  /** The unit's target files and their hashes now. */
  private async targetHashes(unit: PlanUnit): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    for (const file of this.targetsOf(unit)) out[file] = textHash(await this.readRel(file))
    return out
  }

  /** Did the unit's target files change since its verification? A unit verified before hashes were kept records them now. */
  private async targetsMoved(unit: PlanUnit): Promise<boolean> {
    const now = await this.targetHashes(unit)
    const was = this.integrity.targets[unit.id]
    if (was === undefined) {
      this.integrity = { ...this.integrity, targets: { ...this.integrity.targets, [unit.id]: now } }
      return false
    }
    return Object.entries(now).some(([file, hash]) => was[file] !== hash)
  }

  /**
   * Record the units' target hashes now. Every hash is computed first and merged in one synchronous
   * step, so a parallel keepTargets of another unit, or a failVerified / markStale removal made while
   * the hashes were read, is neither overwritten nor brought back. A unit that left verified and
   * integrated while its hashes were read gets none.
   */
  private async keepTargets(units: readonly PlanUnit[]): Promise<void> {
    const computed: Record<string, Record<string, string>> = {}
    for (const unit of units) computed[unit.id] = await this.targetHashes(unit)
    const kept = Object.fromEntries(Object.entries(computed).filter(([id]) => { const s = this.stateOf(id); return s === 'verified' || s === 'integrated' }))
    this.integrity = { ...this.integrity, targets: { ...this.integrity.targets, ...kept } }
    await this.saveIntegrity()
  }

  /**
   * Re-check verified units by the engine alone (no model): the suite, or each unit's target harness.
   * `unknown` when the check could not run (infrastructure, a timeout of the runner, a cancel, no
   * suite baseline yet): no unit is failed for it (fix 6) and done waits for a check that ran.
   */
  private async recheck(units: readonly PlanUnit[]): Promise<'ok' | 'failed' | 'unknown'> {
    const signal = this.abort.signal
    // R3-3: a changed oracle is the campaign's stop, never a unit's failure.
    if (await this.oracleHold() !== null) return 'unknown'
    if (this.adapter.harness === 'test-suite') {
      await this.ensureSuiteBaseline()
      if (this.needsBaseline()) return 'unknown'
      const suite = await this.runSuite(this.session, signal)
      if (signal.aborted || suite.problem === 'cancelled' || (suite.out !== null && suite.out.infrastructure !== null)) return 'unknown'
      if (suite.ok) { await this.keepTargets(units); return 'ok' }
      for (const unit of units) await this.failVerified(unit, `A later edit of ${this.targetsOf(unit).join(', ')} broke the carried tests (${suite.problem ?? 'tests failing'}); the unit is translated again`)
      return 'failed'
    }
    let failed = false
    let unknown = false
    for (const unit of units) {
      if (this.noSourceToolchain()) { await this.keepTargets([unit]); continue }
      const result = await this.goldenRun(unit, signal)
      if (signal.aborted) return 'unknown'
      if (result.transient !== null) { unknown = true; continue }
      if (result.ok) await this.keepTargets([unit])
      else {
        failed = true
        await this.failVerified(unit, `A later edit of ${this.targetsOf(unit).join(', ')} changed this verified unit: ${describe(result.mismatch)}; the unit is translated again`)
      }
    }
    return failed ? 'failed' : unknown ? 'unknown' : 'ok'
  }

  /** A verified (or integrated) unit whose check no longer holds goes back to failed (translated again). */
  private async failVerified(unit: PlanUnit, note: string): Promise<void> {
    const rec = this.fold?.units.get(unit.id)
    if (rec === undefined || !canMove(rec.state, 'failed') || (rec.state !== 'verified' && rec.state !== 'integrated')) return
    await this.recordEvent({ ts: iso(this.deps.now()), unit: unit.id, from: rec.state, to: 'failed', actor: 'engine', attempt: rec.attempt, note: clip(note, 400), evidenceRef: rec.evidenceRef })
    const targets = { ...this.integrity.targets }
    delete targets[unit.id]
    this.checked.delete(unit.id)
    this.integrity = { ...this.integrity, targets }
    await this.saveIntegrity()
    // P3R4-2: a unit that passes its own check but keeps failing the later ones is not translated for ever.
    const returns = this.returns.get(unit.id) ?? 0
    if (returns >= RETURN_LIMIT) await this.park(unit.id, `${RETURN_PARK_LEAD} ${plural(returns, 'time')}: ${clip(note, 300)}`, 'engine')
  }

  /** The adapter's lint over the target once a module settled; warnings go to the unit owning the file (S2-4). */
  private async lintModule(module: string): Promise<void> {
    if (this.plan === null) return
    const units = this.plan.units.filter(u => u.module === module && u.kind === 'body' && ['verified', 'integrated'].includes(this.stateOf(u.id)))
    if (units.length === 0) return
    const signature = units.map(u => `${u.id}:${this.fold?.units.get(u.id)?.history ?? 0}`).join('|')
    if (this.linted.get(module) === signature) return
    const spec = this.adapter.lint(this.buildContext('offline'))
    if (spec === null) return
    const signal = this.abort.signal
    const out = await this.deps.lock.run(this.targetFolder(), () => this.exec(spec, this.session, signal))
    if (signal.aborted || out.infrastructure !== null) return
    this.linted.set(module, signature)
    const parsed = this.adapter.parseLint(toOutput(out))
    const root = this.record.targetRoot === '.' ? '' : `${this.record.targetRoot.replace(/\/+$/u, '')}/`
    const key = (file: string): string => {
      const p = file.replace(/\\/gu, '/').replace(/^\.\//u, '')
      const rel = insideWorkspace(this.workspace, join(this.workspace, p.startsWith(root) || root === '' ? p : `${root}${p}`)) ?? p
      return process.platform === 'win32' ? rel.toLowerCase() : rel
    }
    const byFile = new Map<string, number>()
    for (const d of parsed.diagnostics) {
      if (d.file === null || d.level === 'note') continue
      const k = key(d.file)
      byFile.set(k, (byFile.get(k) ?? 0) + 1)
    }
    const owner = new Map<string, string>()
    for (const unit of units) for (const file of this.targetsOf(unit)) if (!owner.has(key(file))) owner.set(key(file), unit.id)
    for (const unit of units) {
      const warnings = this.targetsOf(unit).reduce((s, file) => s + (owner.get(key(file)) === unit.id ? byFile.get(key(file)) ?? 0 : 0), 0)
      await this.saveEvidence(unit, ev => ({ ...ev, lint: { tool: this.adapter.lintTool, warnings } }))
    }
    if (!this.hostFields.measured.lint) { this.setHost({ measured: { ...this.hostFields.measured, lint: true } }); this.saveLater() }
  }

  /**
   * The stop text when no body unit is verified or integrated and every one is parked by the engine
   * or the unit loop (attempt limit, did not compile, not equivalent, rejected, returned too often,
   * waiting for such a unit), not through `campaign_unit` by the orchestrator, a person or an agent;
   * null otherwise.
   */
  nothingVerified(): string | null {
    const body = (this.plan?.units ?? []).filter(u => u.kind !== 'skeleton')
    if (body.length === 0) return null
    const chosen = new Set(this.hostFields.chosenParks)
    const notes: string[] = []
    for (const unit of body) {
      const rec = this.fold?.units.get(unit.id)
      if (rec === undefined || rec.state !== 'parked' || chosen.has(unit.id)) return null
      const note = (rec.note ?? '').trim()
      // A unit that waits for a parked dependency (R4-10) names no cause of its own.
      if (note === '' || note.startsWith(WAITS_LEAD)) continue
      notes.push(note.startsWith(PARK_LIMIT_LEAD) ? note.slice(PARK_LIMIT_LEAD.length).trim() : note)
    }
    return clip(`${NOTHING_VERIFIED_LEAD} all ${plural(body.length, 'unit')} are parked, so integration does not start. The first reason: ${noEndPeriod(clip(notes[0] ?? 'none recorded', 220))}. Check again queues them again.`, 400)
  }

  private async enterIntegration(): Promise<void> {
    if (this.stage !== 'running' || this.integrating || this.readOnly) return
    this.integrating = true
    try {
      // B.5: a changed source makes its units stale; a later edit of a shared file re-checks verified units.
      const stale = await this.checkSources(null)
      for (const module of this.plan?.modules ?? []) await this.settleModule(module.id)
      if (stale > 0 || !this.allSettled() || this.running.size > 0) {
        if (this.claiming) this.pump()
        return
      }
      if (this.stage !== 'running') return
      // L5-aw1: every unit parked at its attempt limit and none verified: integration has nothing to
      // merge, so it does not start. The campaign stops with one card; Check again queues them again.
      const nothing = this.nothingVerified()
      if (nothing !== null) {
        await this.stopWith('agents', nothing)
        return
      }
      // R3-3: integration starts only on the oracle as approved (every file read and hashed).
      if (await this.oracleHold(true) !== null) return
      await this.checkGval()
      this.record = { ...this.record, stage: 'integrating' }
      this.claiming = false
      await this.save()
      const agent = this.rootAgent()
      if (agent !== undefined) {
        const gval = this.hostFields.gval
        this.appendRun({ state: 'running', phase: 'validation', note: gval !== null && !gval.pass ? clip(`Every unit is verified or parked; integration starts. G-VAL does not pass yet: ${gval.findings.join('; ')}`, 400) : 'Every unit is verified or parked; integration starts.' })
        this.deps.goal.release(agent)
      }
      this.touch()
    } finally {
      this.integrating = false
    }
  }

  runKind(): 'translation' | 'general' { return this.adapter.id === 'refactor:in-place' ? 'general' : 'translation' }

  /** Decision triggers after a unit settled (B.4a): module finished, parked batch. */
  private triggers(agent: AgentLike, module: string): void {
    if (this.plan === null) return
    const host = this.hostFields
    const units = this.plan.units.filter(u => u.module === module && u.kind === 'body')
    const done = units.every(u => { const s = this.stateOf(u.id); return s === 'verified' || s === 'integrated' || s === 'parked' })
    if (done && !host.closed.includes(module) && units.length > 0) {
      const verified = units.filter(u => { const s = this.stateOf(u.id); return s === 'verified' || s === 'integrated' }).length
      const parked = units.length - verified
      const name = this.plan.modules.find(m => m.id === module)?.name ?? module
      this.setHost({ closed: [...host.closed, module] })
      this.deps.goal.requestDecision(agent, `Module ${name} finished: ${verified} of ${plural(units.length, 'unit')} verified${parked > 0 ? `, ${parked} parked` : ''}. Close its task now: tick its open acceptance criteria, then aidlc_task_write with op "close".`)
      this.saveLater()
    }
    const parked = this.plan.units.filter(u => this.stateOf(u.id) === 'parked').length
    if (parked - this.hostFields.parkedReported >= PARKED_BATCH) {
      this.setHost({ parkedReported: parked })
      this.deps.goal.requestDecision(agent, `${plural(parked, 'unit')} ${parked === 1 ? 'is' : 'are'} parked so far; campaign_status lists them with their reasons. You cannot change the plan. Tell the person in two sentences which units are parked and why.`)
      this.saveLater()
    }
  }

  /** Nothing claimable, nothing in flight, but units left: the engine cannot continue without a plan change. */
  private checkStalled(): void {
    if (this.running.size > 0) { this.stalledReported = false; return }
    if (this.plan === null || this.stage !== 'running' || !this.claiming || this.allSettled() || this.stalledReported) return
    // Units waiting for a backoff (a provider outage, a busy agent pool) are not stalled.
    if (this.wake !== null || this.hostFields.stop !== null) return
    const agent = this.rootAgent()
    if (agent === undefined) return
    this.stalledReported = true
    const waiting = this.plan.units.filter(u => !['verified', 'integrated', 'parked'].includes(this.stateOf(u.id))).length
    this.deps.goal.requestDecision(agent, `The engine cannot continue: ${plural(waiting, 'unit')} wait on dependencies that are neither verified nor parked. Park the units that cannot be done with campaign_unit (action "park", with the reason), or tell the person what is missing.`)
  }

  /**
   * Drive one unit to verified or parked. A failure is sorted by its kind (P3-6): waiting for a
   * slot, a provider outage or a transport failure returns the unit to its durable state with a
   * backoff and is never counted; only a failure of the work counts toward parking, and the unit
   * waits at least 30 s before it is claimed again.
   */
  private async driveOne(unit: PlanUnit, generation: number): Promise<void> {
    const rec = this.fold?.units.get(unit.id)
    // P3R3-6: the equivalence, review and escalation budgets are the ledger's counts since the unit's
    // last capture, so a restart, a pause, a slot wait or an outage never hands them back.
    const spent = this.budgets.get(unit.id)
    const progress: Progress = {
      ...startProgress(rec?.state ?? 'queued'), attempt: rec?.attempt ?? 0, round: rec?.round ?? 0,
      eqFailures: spent?.eqFailures ?? 0, rejects: spent?.rejects ?? 0, escalated: spent?.escalated ?? 0,
    }
    const workers = this.unitWorkers(unit, generation)
    const pauses = this.pauses
    try {
      const result = await driveUnit(unit.id, progress, this.adapter, this.networkPolicy(), workers)
      if (result.blocked !== null) this.deps.logger.warn(`campaign unit ${unit.id}: ${result.blocked}`)
      this.failures.delete(unit.id)
      this.flaky.delete(unit.id)
      this.starved.delete(unit.id)
      this.hostFaults.delete(unit.id)
    } catch (error) {
      // Captured ahead of its dependencies: the unit waits at captured and is claimed again when they settle.
      if (error instanceof CaptureAhead) return
      // A stop or a pause cancels role agents and builds: that is not an agent failure.
      if (error instanceof Halted || generation !== this.generation || pauses !== this.pauses) {
        await this.returnToDurable(unit.id, error instanceof Halted ? error.message : 'Stopped by the person; the unit returns to its last durable state')
        return
      }
      if (error instanceof StaleUnit) {
        await this.markStale(unit.id, error.seen, error.message)
        return
      }
      const message = clip(error instanceof Error ? error.message : String(error), 300)
      const kind = failureKind(error)
      const now = this.deps.now()
      if (error instanceof CampaignStop) {
        // R3-8, R3-9: nothing a translator can fix: no attempt, no repair round, the campaign stops with a card.
        await this.returnToDurable(unit.id, clip(`Not this unit's fault; the campaign stopped: ${message}`, 400), true)
        await this.stopWith(error.code, error.message)
        return
      }
      if (kind === 'capacity') {
        // Repeated waits back off (5 s, then up to the provider backoffs), so a full pool writes few records (P3R2-5).
        const n = (this.starved.get(unit.id) ?? 0) + 1
        this.starved.set(unit.id, n)
        this.notBefore.set(unit.id, now + (n <= 1 ? CAPACITY_RETRY_MS : PROVIDER_BACKOFF_MS[Math.min(n - 2, PROVIDER_BACKOFF_MS.length - 1)] ?? CAPACITY_RETRY_MS))
        // P3R2-6: a wait for a slot is no translation attempt.
        await this.returnToDurable(unit.id, `Waiting for a free agent slot: ${message}`, true)
        this.noteSlotWait(this.running.size <= 1)
        return
      }
      if (kind === 'provider' || kind === 'transient') {
        const n = (this.flaky.get(unit.id) ?? 0) + 1
        this.flaky.set(unit.id, n)
        this.notBefore.set(unit.id, now + backoffFor(n))
        // P3R2-6: an outage or an interruption is no translation attempt either.
        await this.returnToDurable(unit.id, `${kind === 'provider' ? 'The model provider failed' : 'Interrupted'}; tried again later: ${message}`, true)
        if (kind === 'provider') await this.providerFailed(message)
        return
      }
      if (!(error instanceof ContentFailure)) {
        // H3-5: an error that is none of the engine's failure classes is not the unit's work (a file
        // the computer still holds busy after the retries, a refused path, a fault of Cortex itself).
        // It is never counted toward parking and never quoted to a test author. The first two in a
        // row for a unit are waited out; the third stops the campaign with a card and Check again.
        const faults = (this.hostFaults.get(unit.id) ?? 0) + 1
        this.hostFaults.set(unit.id, faults)
        this.deps.logger.warn(`campaign unit ${unit.id}: a step could not finish (${String(faults)} in a row): ${message}`)
        if (faults >= HOST_FAULT_LIMIT) {
          this.hostFaults.delete(unit.id)
          await this.returnToDurable(unit.id, clip(`Not this unit's fault; the campaign stopped: ${message}`, 400), true)
          await this.stopWith('setup', clip(`${HOST_FAULT_LEAD} ${unit.name}: ${noEndPeriod(message)}. No unit is parked for it. Check again once the cause is gone.`, 400))
          return
        }
        this.notBefore.set(unit.id, now + backoffFor(faults))
        await this.returnToDurable(unit.id, clip(`Interrupted by a fault outside the unit; tried again later: ${message}`, 400), true)
        return
      }
      // Pass 5 R4-3: a refused capture (the unit is still queued) is said in its next capture prompt.
      if (this.fold?.units.get(unit.id)?.durable === 'queued') this.captureRefusals.set(unit.id, clip(message, 300))
      const count = (this.failures.get(unit.id) ?? 0) + 1
      this.failures.set(unit.id, count)
      if (count >= AGENT_FAILURE_LIMIT) {
        this.failures.delete(unit.id)
        await this.park(unit.id, `${PARK_LIMIT_LEAD} ${message}`, 'engine')
      } else {
        this.notBefore.set(unit.id, now + CONTENT_RETRY_MS)
        await this.returnToDurable(unit.id, `Interrupted: ${message}`)
      }
    } finally {
      this.targets.release(unit.id)
    }
  }

  /**
   * One provider failure: three across units within five minutes stop claiming and pause the run
   * with a problem card; Retry (the run's resume) closes the circuit.
   */
  private async providerFailed(message: string): Promise<void> {
    const now = this.deps.now()
    this.providerTimes = [...this.providerTimes.filter(t => now - t < CIRCUIT.windowMs), now]
    if (this.providerTimes.length < CIRCUIT.failures || this.hostFields.stop !== null || this.stage !== 'running') return
    this.claiming = false
    this.cancelWake()
    const text = clip(`The model provider failed ${this.providerTimes.length} times within a few minutes, so no new unit is started. ${message}`, 400)
    this.setHost({ stop: { code: 'provider', message: text } })
    await this.save()
    this.appendRun({ state: 'paused', phase: 'implementation', note: text })
    this.touch()
  }

  /**
   * Stop the unit loop for a cause no translator can fix (R3-8 `setup`, R3-9 `agents`): no new unit
   * is claimed, the Now card is the problem card with the message and Check again, and the run
   * record is paused with it (a fixed lead before the message, R3-1).
   */
  private async stopWith(code: 'setup' | 'agents', message: string): Promise<void> {
    if (this.hostFields.stop !== null || this.readOnly) return
    this.claiming = false
    this.cancelWake()
    const text = clip(message, 400)
    this.setHost({ stop: { code, message: text } })
    await this.save()
    this.deps.logger.warn(`campaign ${this.id}: stopped (${code}): ${text}`)
    this.appendRun({ state: 'paused', phase: 'implementation', note: clip(`Campaign stopped: ${text}`, 400) })
    this.touch()
  }

  /**
   * "Check again" on a `setup` or `agents` stop of the unit loop: the stop is lifted, units parked
   * for the project setup are queued again (they were never the translator's to fix), and the engine
   * claims. False when the stop is another one, or the cause is known to be still there.
   */
  async retryStop(): Promise<boolean> {
    const code = this.hostFields.stop?.code
    if ((code !== 'setup' && code !== 'agents') || this.stage !== 'running' || this.readOnly) return false
    if (code === 'agents' && this.deps.subagents === null) return false
    const nothing = (this.hostFields.stop?.message ?? '').startsWith(NOTHING_VERIFIED_LEAD)
    const chosen = new Set(this.hostFields.chosenParks)
    this.setHost({ stop: null })
    await this.save()
    for (const unit of this.plan?.units ?? []) {
      const rec = this.fold?.units.get(unit.id)
      if (rec === undefined || rec.state !== 'parked') continue
      const note = rec.note ?? ''
      // After "nothing verified" every engine or loop park comes back, skeletons included (the same
      // set nothingVerified counted); a unit waiting for one comes back through requeueWaiting.
      const again = note.startsWith(PARK_SETUP) || (nothing && !chosen.has(unit.id) && !note.startsWith(WAITS_LEAD))
      if (!again) continue
      await this.recordEvent({ ts: iso(this.deps.now()), unit: unit.id, from: 'parked', to: 'queued', actor: 'engine', attempt: rec.attempt, note: note.startsWith(PARK_SETUP) ? 'Queued again after the project setup was checked again' : 'Queued again: checking again after no unit was verified', evidenceRef: null })
    }
    this.failures.clear()
    this.flaky.clear()
    this.hostFaults.clear()
    this.notBefore.clear()
    this.claiming = !this.pausedByPerson
    this.appendRun({ state: 'running', phase: 'implementation', note: `Checking again; the engine ${unitWords(this.isRefactor).verbs} the units` })
    this.noteProgress()
    this.touch()
    this.pump()
    return true
  }

  /**
   * Why a failed build is the project's and not the unit's (R3-8), or null: it is the first build of
   * the unit's attempt, it is not a missing package (the network rules handle that), and no error it
   * reports names a planned target file: a missing manifest, a configuration error, a tool that
   * printed nothing the parser knows. Errors in another unit's file are that unit's (it may still be
   * translating), so they are left to the ordinary verdict.
   */
  private setupProblem(unit: PlanUnit, out: RunResult, mode: 'offline' | 'fetch', files: readonly string[]): string | null {
    if (out.code === 0 || out.timedOut || out.infrastructure !== null) return null
    const rec = this.fold?.units.get(unit.id)
    if (rec === undefined || rec.state !== 'compiling' || (rec.round ?? 1) > 1) return null
    const text = `${out.stdout}\n${out.stderr}`
    const policy = this.networkPolicy()
    if (policy.ecosystem !== null && missingPackage(policy.ecosystem, text)) return null
    if (mode === 'offline' && afterOfflineFailure(policy, text) !== null) return null
    const output = toOutput(out)
    const verdict = judgeBuild(this.adapter, output, files)
    if (verdict.ok) return null
    const errors = [...verdict.diagnostics, ...this.adapter.parseBuild(output)].filter(d => d.level === 'error')
    if (errors.some(d => d.file !== null && this.plannedTarget(d.file))) return null
    const quote = clip(errors[0]?.message ?? tail(text.trim(), 240), 240)
    return clip(`The target project does not build, and the error is in no unit's file, so no translator can fix it: ${quote === '' ? 'the build failed and printed nothing' : quote}. Fix the project setup (its manifest, its configuration or the toolchain), then check again.`, 400)
  }

  /** The person retried after a provider outage: the circuit closes and the engine claims again. */
  async closeCircuit(): Promise<void> {
    if (this.hostFields.stop?.code !== 'provider') return
    this.providerTimes = []
    this.flaky.clear()
    this.notBefore.clear()
    this.setHost({ stop: null })
    await this.save()
    this.claiming = !this.pausedByPerson && this.stage === 'running'
    this.appendRun({ state: 'running', phase: 'implementation', note: 'Retrying after the model provider failed' })
    this.noteProgress()
    this.touch()
    this.pump()
  }

  /**
   * A transient unit goes back to its last durable state (pause, restart, a failed agent). With
   * `uncounted` (a wait for a slot, a provider outage, an interruption: P3R2-6) a translation that
   * had just started is not an attempt: the attempt it opened is given back.
   */
  private async returnToDurable(id: string, note: string, uncounted = false): Promise<void> {
    const rec = this.fold?.units.get(id)
    if (rec === undefined || !TRANSIENT.has(rec.state)) return
    const to = canMove(rec.state, rec.durable) ? rec.durable : 'queued'
    const attempt = uncounted && rec.state === 'translating' ? Math.max(0, rec.attempt - 1) : rec.attempt
    await this.recordEvent({ ts: iso(this.deps.now()), unit: id, from: rec.state, to, actor: 'engine', attempt, note: clip(note, 400), evidenceRef: null }).catch(error => {
      if (!(error instanceof Halted)) throw error
    })
  }

  /** Park a unit (the orchestrator's decision, the person, or the engine at its budget). */
  async park(id: string, reason: string, actor: string): Promise<boolean> {
    const rec = this.fold?.units.get(id)
    if (rec === undefined || !canMove(rec.state, 'parked') || this.readOnly) return false
    await this.recordEvent({ ts: iso(this.deps.now()), unit: id, from: rec.state, to: 'parked', actor, attempt: rec.attempt, note: clip(reason, 400), evidenceRef: rec.evidenceRef })
    // A park somebody chose (campaign_unit) is not the engine's: it never counts as "nothing verified".
    if (actor !== 'engine' && !this.hostFields.chosenParks.includes(id)) { this.setHost({ chosenParks: [...this.hostFields.chosenParks, id] }); this.saveLater() }
    await this.dropUnproven(id)
    // A unit waiting for a target file stops waiting.
    this.targets.wake()
    return true
  }

  /**
   * A23 item 34b: a parked unit of the in-place pair (js->ts) stays JavaScript, so the TypeScript twin
   * its translator wrote beside it is removed (only a file no other unit targets), with a note in the
   * unit's evidence. No unproven twin stays beside the source.
   */
  private async dropUnproven(id: string): Promise<void> {
    if (this.adapter.id !== 'js->ts') return
    const unit = this.unit(id)
    if (unit === undefined || unit.kind !== 'body') return
    const others = new Set((this.plan?.units ?? []).filter(u => u.id !== id).flatMap(u => this.targetsOf(u)).map(fileKey))
    const created = new Set((this.integrity.created?.[id] ?? []).map(fileKey))
    const removed: string[] = []
    for (const target of this.targetsOf(unit)) {
      if (!created.has(fileKey(target)) || others.has(fileKey(target)) || unit.files.some(f => fileKey(f) === fileKey(target))) continue
      try {
        if (await removeFileInside(this.deps.files, this.workspace, target)) removed.push(target)
      } catch (error) {
        this.deps.logger.warn(`campaign unit ${id}: the unproven target ${target} was not removed: ${String(error)}`)
      }
    }
    if (removed.length === 0) return
    const targets = { ...this.integrity.targets }
    delete targets[id]
    this.checked.delete(id)
    this.integrity = { ...this.integrity, targets }
    await this.saveIntegrity()
    await this.addNote(id, `Parked, so the unit stays JavaScript: the unproven ${removed.join(', ')} was removed.`)
  }

  /** Verified units of a module (or one unit) become integrated (the tool checks the build, tests and differential run first). */
  async integrate(ids: readonly string[], actor: string): Promise<number> {
    let n = 0
    for (const id of ids) {
      const rec = this.fold?.units.get(id)
      if (rec === undefined || rec.state !== 'verified') continue
      await this.recordEvent({ ts: iso(this.deps.now()), unit: id, from: 'verified', to: 'integrated', actor, attempt: rec.attempt, note: null, evidenceRef: rec.evidenceRef })
      n++
    }
    return n
  }

  /** A role agent's or the orchestrator's note on a unit (kept as the unit's last note in its evidence). */
  async addNote(id: string, note: string): Promise<void> {
    if (this.unit(id) === undefined || this.readOnly) return
    const list = [...(this.notes.get(id) ?? []), { at: iso(this.deps.now()), note: clip(note, 400) }].slice(-5)
    this.notes.set(id, list)
    await this.enqueue(() => retryBusy(() => this.store.writeJson('notes.json', Object.fromEntries(this.notes))))
  }

  /** Notes per unit (last five), kept in `notes.json`. */
  readonly notes = new Map<string, { at: string; note: string }[]>()

  /** A fetch a tool build made (B.4 evidence): on the unit, or on the campaign for a whole build. */
  async recordFetch(id: string | null, record: { registry: string; command: string; at: string }): Promise<void> {
    const unit = id === null ? undefined : this.unit(id)
    if (unit === undefined) {
      this.setHost({ network: [...this.hostFields.network, record].slice(-50) })
      await this.save()
      this.touch()
      return
    }
    await this.saveEvidence(unit, ev => ({ ...ev, network: [...ev.network, record].slice(-50) }))
  }

  /** The newest whole-target build and the target tree it built (integration is reported only after a passing one of the current tree). */
  async noteWholeBuild(ok: boolean, tree: string | null = null): Promise<void> {
    this.setHost({ lastWholeBuild: { ok, at: iso(this.deps.now()), tree } })
    await this.save()
  }

  /** The newest run of the carried tests and the tree it ran on (test-suite integration needs a passing one of the current tree). */
  async noteWholeTest(ok: boolean, tree: string | null = null): Promise<void> {
    this.setHost({ lastWholeTest: { ok, at: iso(this.deps.now()), tree } })
    await this.save()
  }

  /**
   * One hash over the target as it is now (R2-5): every planned target file, the scaffolded project
   * files of the target root and, for a test-suite campaign, the runner configuration. Integration
   * is accepted only for the tree the last whole build (and the carried tests) ran on.
   */
  async targetTreeHash(): Promise<string> {
    const files = new Set<string>()
    for (const unit of this.plan?.units ?? []) for (const file of this.targetsOf(unit)) files.add(file)
    for (const file of Object.keys(this.integrity.config ?? {})) files.add(file)
    for (const file of this.hostFields.projectFiles) files.add(file)
    const parts: string[] = []
    for (const file of [...files].sort()) parts.push(`${file}\u0000${textHash(await this.readRel(file))}`)
    return sha256(parts.join('\n'))
  }

  /**
   * Append one ledger event and apply it, in ledger order (the write chain), then keep the summary
   * and the module's JUnit file current. An event whose `from` no longer matches the unit's state
   * (it moved meanwhile) is not written.
   */
  async recordEvent(event: LedgerEvent): Promise<void> {
    const fold = this.fold
    if (fold === null || this.readOnly) return
    await this.enqueue(async () => {
      const rec = fold.units.get(event.unit)
      if (rec !== undefined && rec.state !== event.from) throw new Halted('The unit was moved by someone else')
      await this.store.append([event])
      if (applyEvent(fold, event)) countBudget(this.budgets, event, this.returns)
    })
    this.noteProgress()
    if (event.to === 'verified' || event.to === 'parked' || event.to === 'integrated' || event.from === 'verified' || event.from === 'integrated') {
      const unit = this.unit(event.unit)
      if (unit !== undefined) this.writeDerived(unit.module)
    }
    // Pass 5 R4-10: a dependency queued again brings back the units that waited for it.
    if (event.from === 'parked' && this.hostFields.chosenParks.includes(event.unit)) { this.setHost({ chosenParks: this.hostFields.chosenParks.filter(id => id !== event.unit) }); this.saveLater() }
    if (event.from === 'parked' && event.to === 'queued') await this.requeueWaiting(event.unit)
    this.touch()
  }

  /**
   * Pass 5 R4-10: in a pair whose units share a target file (cpp->rust, py->go), a parked unit leaves
   * its stub there, so every caller would fail its golden run and park as not equivalent after three
   * translations. Such a caller is parked at once with the reason, and queued again with its dependency.
   */
  private cascades(): boolean { return this.adapter.id === 'cpp->rust' || this.adapter.id === 'py->go' }

  private readonly cascading = new Set<string>()

  private parkWaiting(data: { order: readonly PlanUnit[] }): void {
    if (!this.cascades()) return
    for (const unit of data.order) {
      if (this.running.has(unit.id) || this.cascading.has(unit.id)) continue
      const state = this.stateOf(unit.id)
      if (state === 'verified' || state === 'integrated' || state === 'parked') continue
      const dep = unit.deps.find(d => this.stateOf(d) === 'parked')
      if (dep === undefined) continue
      this.cascading.add(unit.id)
      void this.park(unit.id, `${WAITS_LEAD} ${dep}, which is parked`, 'engine')
        .catch(error => this.deps.logger.warn(`campaign unit ${unit.id}: ${String(error)}`))
        .finally(() => { this.cascading.delete(unit.id); this.pump() })
    }
  }

  private async requeueWaiting(dep: string): Promise<void> {
    for (const unit of this.plan?.units ?? []) {
      const rec = this.fold?.units.get(unit.id)
      if (rec === undefined || rec.state !== 'parked' || !(rec.note ?? '').startsWith(`${WAITS_LEAD} ${dep},`)) continue
      await this.recordEvent({ ts: iso(this.deps.now()), unit: unit.id, from: 'parked', to: 'queued', actor: 'engine', attempt: rec.attempt, note: `Queued again: ${dep} was queued again`, evidenceRef: rec.evidenceRef })
    }
  }

  /**
   * `summary.json` and the modules' JUnit files, derived from the ledger: queued once for every
   * module that settled meanwhile and computed when the write runs, so the newest state lands last.
   * A failure is logged; the ledger stays the truth.
   */
  private writeDerived(module: string): void {
    this.derivedModules.add(module)
    if (this.derivedQueued) return
    this.derivedQueued = true
    void this.enqueue(async () => {
      this.derivedQueued = false
      const modules = [...this.derivedModules]
      this.derivedModules.clear()
      if (this.plan === null || this.fold === null) return
      const at = iso(this.deps.now())
      const summary = buildSummary(this.plan, this.fold, this.evidence, at)
      await retryBusy(() => this.store.writeJson('summary.json', { ...summary, suite: this.hostFields.suite, gval: this.hostFields.gval, measured: this.hostFields.measured }))
      for (const m of modules) await this.writeJunit(m, at)
    }).catch(error => { if (!this.readOnly) this.deps.logger.warn(`campaign: writing the summary failed: ${String(error)}`) })
  }

  /**
   * The G-VAL floor of this campaign: always the approved design's (R2-3 of pass 5). Without a source
   * toolchain units end at `static` (B.6 "Static only"), below the floor: such a campaign closes only
   * through the person's kit waiver.
   */
  gvalFloor(): EvidenceLevel {
    return this.record.thresholds.floor
  }

  /**
   * One module's JUnit file (B.5, S1-3): verified and integrated units pass at the floor or better
   * and are skipped below it; a parked unit is a failure with its reason, so the kit's G-VAL counts it.
   */
  private async writeJunit(module: string, at: string): Promise<void> {
    if (this.plan === null || this.fold === null) return
    const units = this.plan.units.filter(u => u.module === module && u.kind === 'body' && ['verified', 'integrated', 'parked'].includes(this.stateOf(u.id)))
    const first = units[0] ?? this.plan.units.find(u => u.module === module)
    const xml = junitXml({
      module, requirement: `REQ-CAMPAIGN-${shortHash(module).slice(0, 6).toUpperCase()}`, testFile: first === undefined ? module : this.targetsOf(first)[0] ?? module,
      units: units.map(u => {
        const ev = this.evidence.get(u.id)
        const state = this.stateOf(u.id) as 'verified' | 'integrated' | 'parked'
        return {
          id: u.id, name: u.name, level: ev === undefined ? (state === 'parked' ? 'parked' : 'static') : evidenceLevel(ev, state), timeMs: ev?.durationMs ?? 0,
          pairs: ev?.golden.total ?? 0, tests: ev?.tests.passed ?? 0, state, reason: state === 'parked' ? this.fold?.units.get(u.id)?.note ?? null : null,
        }
      }),
      at, floor: this.gvalFloor(),
    })
    await retryBusy(() => this.store.writeText(`junit/${junitFile(module)}`, xml))
  }

  /** G-VAL (B.6) over every body unit: the share at the floor, unjustified unsafe, lint. */
  gvalNow(): { pass: boolean; findings: string[]; share: number } {
    const units = (this.plan?.units ?? []).filter(u => u.kind === 'body').map(u => ({ state: this.stateOf(u.id), record: this.evidence.get(u.id) ?? null }))
    return gvalCheck(units, { ...this.record.thresholds, floor: this.gvalFloor() })
  }

  /** Check G-VAL now: kept in the record, written to `report.md` and every module's JUnit file. */
  async checkGval(): Promise<{ pass: boolean; findings: string[]; share: number }> {
    const result = this.gvalNow()
    const at = iso(this.deps.now())
    this.setHost({ gval: { ...result, at } })
    await this.save()
    for (const module of this.plan?.modules ?? []) this.writeDerived(module.id)
    const c = this.counts()
    const suite = this.hostFields.suite
    const lines = [
      `# Campaign report: ${this.record.pair.from} to ${this.record.pair.to}`, '',
      `Checked ${at}.`, '',
      `- Units verified: ${c.verified} of ${c.total}; parked: ${c.parked}.`,
      `- Evidence floor: ${this.gvalFloor()}; share at the floor or better: ${Math.round(result.share * 100)} % (needed ${Math.round(this.record.thresholds.share * 100)} %).`,
      `- Carried tests: ${suite === null ? 'not run' : `${suite.passed + suite.failed} (${suite.failed} failing)`}.`,
      `- Unsafe blocks: ${this.hostFields.measured.unsafe ? 'measured per unit' : 'not measured yet'}; lint: ${this.hostFields.measured.lint ? 'measured per module' : 'not measured yet'}.`,
      `- Units whose source changed after the approval: ${this.hostFields.staleAfterApproval} (captured and translated again from the changed source).`,
      ...nullCheckLine(this.hostFields.nullChecks),
      '', `## G-VAL: ${result.pass ? 'passes' : 'does not pass'}`, '',
      ...result.findings.length === 0 ? ['No findings.'] : result.findings.map(f => `- ${f}`), '',
    ]
    await this.writeText('report.md', lines.join('\n'))
    this.touch()
    return result
  }

  private evidenceFor(unit: PlanUnit): EvidenceRecord {
    let ev = this.evidence.get(unit.id)
    if (ev === undefined) {
      ev = { ...emptyEvidence(unit.id, unit.name, unit.module), sourceHash: unit.hash, sourceFiles: unit.files, targetFiles: this.targetsOf(unit) }
      this.evidence.set(unit.id, ev)
    }
    return ev
  }

  private async saveEvidence(unit: PlanUnit, patch: (ev: EvidenceRecord) => EvidenceRecord): Promise<string> {
    const next = { ...patch(this.evidenceFor(unit)), at: iso(this.deps.now()) }
    this.evidence.set(unit.id, next)
    this.touch()
    // The newest record of the unit when the write runs (a later patch may have landed meanwhile).
    return this.enqueue(() => retryBusy(() => this.store.writeEvidence(unit.id, this.evidence.get(unit.id) ?? next)))
  }

  // ---- what the engine runs itself (no model in the loop) ------------------------------------------

  /** No source toolchain: nothing can be captured by execution (B.6 static path). */
  noSourceToolchain(): boolean {
    const needsSource = this.adapter.tools.some(t => t.role === 'source')
    return needsSource && this.record.toolchain !== null && !this.record.toolchain.source
  }

  private unitFolder(unit: PlanUnit, kind: 'golden' | 'harness'): string {
    return `${this.relDir}/${kind}/${unitDirOf(unit.id)}`
  }

  /**
   * The unit's golden cases file as A07's one reader gives it (R3-2): the cases with each input's
   * text as written (integers beyond 2^53 and the bare words NaN and Infinity survive), and every
   * problem of the file (a line that is not a case is never dropped in silence).
   */
  async parseUnitCases(unit: PlanUnit): Promise<{ cases: GoldenCase[]; problems: string[]; bad: number }> {
    return parseCases(await this.readRel(`${this.unitFolder(unit, 'golden')}/${CASES_FILE}`))
  }

  /** The unit's golden cases (counted by the engine). */
  async readCases(unit: PlanUnit): Promise<GoldenCase[]> {
    return (await this.parseUnitCases(unit)).cases
  }

  /** The unit's `source.*` or `target.*` harness, workspace-relative, or null. */
  async harnessOf(unit: PlanUnit, stem: 'source' | 'target'): Promise<string | null> {
    for (const ext of HARNESS_EXTS) {
      const rel = `${this.unitFolder(unit, 'harness')}/${stem}${ext}`
      if (await this.deps.files.exists(join(this.workspace, rel))) return rel
    }
    return null
  }

  /** Hash of the unit's golden folder and every file of its harness folder (build output folders aside, R2-6). */
  async goldenHash(unit: PlanUnit): Promise<string> {
    const golden = await hashTree(this.deps.files.fs, join(this.workspace, this.unitFolder(unit, 'golden')))
    const harness = await hashTree(this.deps.files.fs, join(this.workspace, this.unitFolder(unit, 'harness')))
    return sha256(`${golden}\n${harness}`)
  }

  /** Why the unit's harness folder may not run (a compiled module, a file naming the golden cases), or null (R2-2, R2-6). */
  async harnessFolderProblem(unit: PlanUnit): Promise<string | null> {
    const folder = this.unitFolder(unit, 'harness')
    const texts = new Map<string, string | null>()
    for (const rel of await filesUnder(this.deps.files.fs, join(this.workspace, folder))) texts.set(rel, await this.readRel(`${folder}/${rel}`))
    return harnessProblem(this.relDir, unitDirOf(unit.id), texts)
  }

  /** The inputs file of a unit's harness run, workspace-relative (in the workspace cache, A07 `inputsPath`). */
  private inputsFile(unit: PlanUnit, role: 'source' | 'target'): string {
    return `.cortex/aidlc/cache/harness/${unitDirOf(unit.id)}/${role}.inputs.jsonl`
  }

  /**
   * Run one harness file of a unit, confined in the root's policy, on an inputs file the engine
   * writes from the cases: the inputs alone, never the expected values (R2-2).
   */
  private runHarness(unit: PlanUnit, rel: string, role: 'source' | 'target', cases: readonly GoldenCase[], signal: AbortSignal, lock: boolean): Promise<RunResult> {
    const inputs = this.inputsFile(unit, role)
    // R3-7: Python is started the way the toolchain check found it (python, python3 or py -3).
    const argv = harnessArgv(rel, inputs, pythonCommand(this.record.toolchain))
    const run = async (): Promise<RunResult> => {
      await writeInside(this.deps.files, this.workspace, inputs, inputsText(cases))
      // Pass 5 R4-4: build output of a compiling harness goes to the unit's folder in the workspace cache.
      // H3-2: every harness run gets the base environment of A07 (UTF-8 output, no bytecode files, no colour codes).
      const out = harnessOutPath(this.workspace, unitDirOf(unit.id))
      await writeInside(this.deps.files, this.workspace, `${harnessOutRel(unitDirOf(unit.id))}/.keep`, '')
      return this.exec({ argv, cwd: this.workspace, env: { ...HARNESS_BASE_ENV, ...this.adapter.cacheEnv(this.workspace), [HARNESS_OUT_ENV]: out }, timeoutMs: HARNESS_DEADLINE_MS }, this.session, signal)
    }
    return lock ? this.deps.lock.run(this.targetFolder(), run) : run()
  }

  /**
   * The unit's targets were never translated: each is missing or still the skeleton the module's
   * skeleton unit left there (the target harness must then not match, R2-2).
   */
  private async untranslated(unit: PlanUnit): Promise<boolean> {
    for (const file of this.targetsOf(unit)) {
      const text = await this.readRel(file)
      if (text === null) continue
      const skeleton = this.integrity.skeleton[file]
      if (skeleton === undefined || textHash(text) !== skeleton) return false
    }
    return true
  }

  /**
   * Why the unit's target files cannot be the translation (R2-1 of pass 5): one is missing, or still
   * the skeleton stub, or (C++ to Rust, Python to Go) a verbatim copy of a source file.
   */
  private async targetProblem(unit: PlanUnit): Promise<string | null> {
    const inPlace = this.adapter.id === 'refactor:in-place'
    // Fix 7: only where a source text can never be valid target text (C++ is not Rust, Python is not
    // Go). A JavaScript file can already be valid strict TypeScript (a barrel, constants), so a
    // byte-for-byte copy is a correct js->ts translation; tsc --strict and the carried suite check it.
    const copyCheck = this.adapter.id === 'cpp->rust' || this.adapter.id === 'py->go'
    const targets = this.targetsOf(unit)
    // R3-12 e: an in-place unit is its own target; when every file is what it was before the unit's
    // first translation, nothing was refactored.
    const before = inPlace && unit.kind === 'body' ? this.integrity.original[unit.id] : undefined
    let untouched = 0
    for (const file of targets) {
      const text = await this.readRel(file)
      if (text === null) return `the translator did not write ${file}`
      const hash = textHash(text)
      if (!inPlace && this.integrity.skeleton[file] === hash && unit.kind === 'body') return `${file} is still the module skeleton; the translator did not write this unit`
      if (before !== undefined && before[file] === hash) untouched++
      if (copyCheck) {
        for (const source of unit.files) {
          if (source === file) continue
          const original = await this.readRel(source)
          if (original !== null && original === text) return `${file} is a verbatim copy of ${source}`
        }
      }
    }
    if (before !== undefined && targets.length > 0 && untouched === targets.length) return `the translator changed nothing in ${targets.join(', ')}`
    return null
  }

  /**
   * The engine's golden comparison of a unit (S1-2): the golden files must be the ones captured,
   * the target harness runs on every case input, each output is compared with the adapter's
   * `compare`, and the golden files must still be the same after the run (S2-1).
   */
  async goldenRun(unit: PlanUnit, signal: AbortSignal): Promise<GoldenResult> {
    const fail = (input: string, expected: string, got: string, total = 0): GoldenResult => ({ ok: false, matched: 0, total, mismatch: { input, expected, got }, transient: null })
    const recorded = this.integrity.golden[unit.id]
    if (recorded === undefined || await this.goldenHash(unit) !== recorded) return fail('the golden files', 'unchanged since the capture', 'the golden or harness files changed after the capture')
    const cases = await this.readCases(unit)
    if (cases.length === 0) return fail('the golden cases', 'at least one case', `no case in ${this.unitFolder(unit, 'golden')}/${CASES_FILE}`)
    const target = await this.harnessOf(unit, 'target')
    if (target === null) return fail('the target harness', `${this.unitFolder(unit, 'harness')}/target.py (or .js, .mjs, .cjs)`, 'missing', cases.length)
    const out = await this.runHarness(unit, target, 'target', cases, signal, true)
    if (out.infrastructure !== null) return { ok: false, matched: 0, total: cases.length, mismatch: null, transient: out.infrastructure }
    if (await this.goldenHash(unit) !== recorded) return fail('the golden files', 'unchanged by the run', 'the target harness run changed the golden or harness files', cases.length)
    const compared = compareCases(this.adapter, cases, out.stdout, toleranceOf(this.record.policy))
    if (out.code !== 0) return { ok: false, matched: compared.matched, total: compared.total, mismatch: compared.first ?? { input: 'the target harness', expected: 'exit code 0', got: clip(`exit ${String(out.code)}${out.timedOut ? ' (timed out)' : ''}: ${tail(out.stderr, 300)}`, 400) }, transient: null }
    const ok = compared.total > 0 && compared.matched === compared.total
    return { ok, matched: compared.matched, total: compared.total, mismatch: ok ? null : compared.first, transient: null }
  }

  /**
   * The carried suite against the target (S1-1): the adapter's `testPlan` when it has one (a tree
   * built from the target under the workspace cache), else its `test` command; the target folder's
   * build lock is held for the whole run. A run that printed no test result never passes (S2-6).
   */
  async runSuite(session: SessionLike, signal: AbortSignal, underCheck: string | null = null, options: { baseline?: boolean } = {}): Promise<SuiteResult> {
    const ctx = this.buildContext('offline')
    const makePlan = this.adapter.testPlan
    // R2-1 of pass 5: only READY translated files are emitted (the unit under check and files whose
    // every unit is verified); a ready target that does not exist fails as "Not emitted", never
    // falls back to its original. The baseline run emits none (the untranslated code).
    const emit = this.plan === null ? [] : options.baseline === true ? [] : readyTargets(this.plan, this.fold, u => this.targetsOf(u), underCheck)
    const plan = makePlan === undefined ? null : makePlan.call(this.adapter, ctx, await this.deps.files.list(this.workspace), emit)
    const judge = (out: RunResult): SuiteResult => this.suiteOf(out, options.baseline === true)
    return this.deps.lock.run(this.targetFolder(), async () => {
      if (plan === null) return judge(await this.exec(this.adapter.test(ctx), session, signal))
      try {
        await removeInside(this.deps.files, this.workspace, plan.clean)
        for (const pair of plan.copy) await copyInside(this.deps.files, this.workspace, pair.from, pair.to)
        for (const file of plan.write) {
          const rel = insideWorkspace(this.workspace, file.path)
          if (rel === null || rel === '') throw new Error(`refused a test file outside the workspace: ${file.path}`)
          await writeInside(this.deps.files, this.workspace, rel, file.text)
        }
        for (const step of plan.prepare) {
          const out = await this.exec(step, session, signal)
          if (signal.aborted) return { ok: false, counts: { passed: 0, failed: 0 }, problem: 'cancelled', out }
          if (out.infrastructure !== null) return { ok: false, counts: { passed: 0, failed: 0 }, problem: out.infrastructure, out }
          if (!(step.okCodes ?? [0]).includes(out.code ?? -1)) {
            return { ok: false, counts: { passed: 0, failed: 0 }, problem: clip(`The ${step.purpose} step before the tests failed (exit ${String(out.code)}): ${tail(`${out.stdout}\n${out.stderr}`.trim(), 300)}`, 400), out }
          }
        }
        for (const expected of plan.expect) {
          if (!(await this.deps.files.exists(expected.path))) return { ok: false, counts: { passed: 0, failed: 0 }, problem: `Not emitted: ${expected.source}`, out: null }
        }
        return judge(await this.exec(plan.run, session, signal))
      } finally {
        await removeInside(this.deps.files, this.workspace, plan.clean).catch(error => this.deps.logger.warn(`campaign: removing the test tree failed: ${String(error)}`))
      }
    })
  }

  /**
   * A suite run's verdict: exit 0, no failure, at least one test, and (R2-4, R2-7) at least as many
   * passing tests as the untranslated code had, so a test switched off, skipped or dropped from the
   * runner configuration fails the run. The baseline run itself is judged without that floor.
   */
  private suiteOf(out: RunResult, baseline = false): SuiteResult {
    const counts = this.adapter.parseTests(toOutput(out))
    if (out.infrastructure !== null) return { ok: false, counts, problem: out.infrastructure, out }
    const floor = baseline ? 0 : this.integrity.suite?.passed ?? 0
    const ok = out.code === 0 && counts.failed === 0 && counts.passed > 0 && counts.passed >= floor
    const problem = ok ? null
      : counts.passed + counts.failed === 0 ? 'The test run printed no test result (no test ran, or its summary was not recognised)'
        : counts.failed > 0 ? `${counts.failed} of ${counts.passed + counts.failed} tests failing`
          : out.code === 0 && counts.passed < floor ? `only ${counts.passed} tests passed; ${floor} passed on the untranslated code, so tests were dropped or switched off`
            : `the test command exited ${String(out.code)}`
    // N1: the sandbox refused the runner's child processes: said as that, never as failing tests.
    const sandbox = suiteSandboxProblem({ ok, counts, stdout: out.stdout, stderr: out.stderr })
    return sandbox === null ? { ok, counts, problem, out } : { ok, counts, problem: sandbox, out, sandbox: true }
  }

  /**
   * The carried suite on the untranslated code, measured once (R2-4): every later run must pass at
   * least that many tests. A js->ts suite can be measured at any time (the originals stay beside the
   * translations and the baseline emits none); an in-place refactor only before its first
   * translation, so no unit of a test-suite campaign is claimed before it is known (R2-7). A run
   * that could not start (infrastructure) is tried again after BASELINE_RETRY_MS; after those the
   * campaign stops with a problem card (Check again). A cancelled run is measured on the next pump.
   */
  async ensureSuiteBaseline(): Promise<void> {
    if (this.adapter.harness !== 'test-suite' || this.integrity.suite !== null || this.readOnly) return
    const stop = this.hostFields.stop?.code
    if (stop === 'baseline' || stop === 'integrity') return
    if (this.adapter.testPlan === undefined && (this.fold === null || [...this.fold.units.values()].some(u => u.attempt > 0 || u.state !== 'queued'))) {
      await this.stopForBaseline('The carried tests were not measured on the untranslated code before the first unit was refactored, so a test switched off later could not be noticed. Stop the campaign and start it again on the unrefactored code.')
      return
    }
    this.baselineJob ??= (async () => {
      const signal = this.abort.signal
      const suite = await this.runSuite(this.session, signal, null, { baseline: true })
      if (signal.aborted || suite.problem === 'cancelled') return
      if (suite.out === null || suite.out.infrastructure !== null) { await this.baselineFailed(suite.problem ?? 'the test run could not start'); return }
      this.baselineFailures = 0
      // N1: a baseline no unit can be verified against is never stored: every unit would be claimed,
      // fail the same suite three times and park as Not equivalent. The campaign stops with the
      // reason instead (Check again measures it again); no role agent starts for it.
      if (suite.sandbox === true) { await this.stopForBaseline(SUITE_SANDBOX_TEXT); return }
      if (suite.counts.failed > 0 || suite.counts.passed === 0) { await this.stopForBaseline(suiteFailsText(suite.counts)); return }
      const measured = { passed: suite.counts.passed, failed: suite.counts.failed }
      this.integrity = { ...this.integrity, suite: { ...measured, at: iso(this.deps.now()) } }
      await this.saveIntegrity()
      // R2-1: the next load compares the baseline on disk with this record.
      this.noteRecord(suiteNote(measured))
    })().catch(error => {
      // Measured again before the next suite run; a write dropped by a read-only run is not a failure.
      if (!(error instanceof Halted)) this.deps.logger.warn(`campaign: measuring the carried tests on the untranslated code failed: ${String(error)}`)
    }).finally(() => { this.baselineJob = null })
    await this.baselineJob
  }

  /** A test-suite campaign whose carried suite was not measured on the untranslated code yet. */
  needsBaseline(): boolean {
    return this.adapter.harness === 'test-suite' && this.integrity.suite === null
  }

  /** Measure the baseline now unless a measurement or its retry timer is pending or the campaign stopped; then claim. */
  private measureBaselineLater(): void {
    if (this.baselineJob !== null || this.baselineWake !== null || this.hostFields.stop !== null) return
    void this.ensureSuiteBaseline().then(() => { if (!this.needsBaseline()) this.pump() })
  }

  /** The baseline run could not start: try again after a backoff; after the last one the campaign stops with a card. */
  private async baselineFailed(problem: string): Promise<void> {
    this.baselineFailures++
    const delay = BASELINE_RETRY_MS[this.baselineFailures - 1]
    if (delay !== undefined) {
      this.baselineWake?.()
      this.baselineWake = null
      let fired = false
      const cancel = this.timer(() => { fired = true; this.baselineWake = null; this.pump() }, delay)
      if (!fired) this.baselineWake = cancel
      return
    }
    const tries = this.baselineFailures
    this.baselineFailures = 0
    await this.stopForBaseline(`The carried tests could not be run on the untranslated code (${plural(tries, 'try', 'tries')}: ${clip(problem, 200)}). No unit is translated before their count is known. Fix the cause, then check again.`)
  }

  private async stopForBaseline(message: string): Promise<void> {
    this.setHost({ stop: { code: 'baseline', message: clip(message, 500) } })
    this.claiming = false
    await this.save()
    this.touch()
  }

  /**
   * "Check again" on the baseline card (R2-7): the stop is lifted and the measurement runs again;
   * the units go on once it is known. Returns the stop message when it still cannot be measured.
   */
  async retryBaseline(): Promise<string | null> {
    if (this.hostFields.stop?.code !== 'baseline') return null
    this.setHost({ stop: null })
    this.baselineFailures = 0
    await this.save()
    await this.ensureSuiteBaseline()
    if (this.needsBaseline()) return this.hostFields.stop?.message ?? 'The carried tests could not be measured yet; the engine tries again shortly.'
    this.claiming = !this.pausedByPerson && this.stage === 'running'
    this.noteProgress()
    this.touch()
    this.pump()
    return null
  }

  /** The carried suite's figures, kept once for the campaign (S2-5). */
  private async noteSuite(counts: { passed: number; failed: number }): Promise<void> {
    if (counts.passed + counts.failed === 0) return
    this.setHost({ suite: { ...counts, at: iso(this.deps.now()) } })
    this.saveLater()
  }

  /** Tests of the carried suite that reach a unit (the index's call edges from test definitions). */
  private async testsReaching(unit: PlanUnit): Promise<number> {
    if (this.reach === null) {
      const reach = new Map<string, number>()
      const index = await this.loadIndex()
      if (index !== null) {
        const byId = new Map(index.definitions.map(d => [d.id, d]))
        const top = (id: string): string => {
          let current = byId.get(id)
          for (let guard = 0; current !== undefined && current.parent !== null && guard < 32; guard++) current = byId.get(current.parent)
          return current?.id ?? id
        }
        const unitOfDef = new Map<string, string>()
        for (const u of this.plan?.units ?? []) for (const d of u.defs) unitOfDef.set(d, u.id)
        const seen = new Set<string>()
        for (const edge of index.edges) {
          if (byId.get(edge.from)?.test !== true) continue
          const owner = unitOfDef.get(top(edge.to))
          if (owner === undefined) continue
          const key = `${top(edge.from)}>${owner}`
          if (seen.has(key)) continue
          seen.add(key)
          reach.set(owner, (reach.get(owner) ?? 0) + 1)
        }
      }
      this.reach = reach
    }
    return this.reach.get(unit.id) ?? 0
  }

  /** The text of a unit's target files (for the static checks). */
  private async targetText(unit: PlanUnit): Promise<string> {
    const parts: string[] = []
    for (const file of this.targetsOf(unit)) parts.push(await this.readRel(file) ?? '')
    return parts.join('\n')
  }

  /** The figures of the unit's target files before its first translation (kept across restarts). */
  private async ensureBaseline(unit: PlanUnit): Promise<void> {
    if (this.integrity.baseline[unit.id] !== undefined) return
    // A23 34b, N4: the target files that did not exist before this unit's first translation (only
    // those may be removed again when it parks; a file the person had is never touched). Written
    // once, with the baseline, into integrity.json: after a restart mid-unit the twin is already
    // there and would read as the person's.
    let absent: string[] | null = null
    if (this.adapter.id === 'js->ts') {
      absent = []
      for (const target of this.targetsOf(unit)) if (!await this.deps.files.exists(join(this.workspace, target))) absent.push(target)
    }
    const figures = staticFigures(this.adapter, await this.targetText(unit))
    // R3-12 e: an in-place unit's files as they were, so a translation that changed nothing is seen.
    const original = this.adapter.id === 'refactor:in-place' && unit.kind === 'body' ? await this.targetHashes(unit) : null
    this.integrity = {
      ...this.integrity, baseline: { ...this.integrity.baseline, [unit.id]: figures },
      ...original === null ? {} : { original: { ...this.integrity.original, [unit.id]: original } },
      ...absent === null ? {} : { created: { ...this.integrity.created, [unit.id]: absent } },
    }
    await this.saveIntegrity()
  }

  /** Unsafe blocks and mapping rules the unit added, against the budget (S2-4); stored in its evidence. */
  private async staticCheck(unit: PlanUnit): Promise<string | null> {
    const before: StaticFigures = this.integrity.baseline[unit.id] ?? { blocks: 0, justified: 0, rules: {} }
    const after = staticFigures(this.adapter, await this.targetText(unit))
    const verdict = staticVerdict(this.adapter, before, after, this.record.unsafeBudget)
    await this.saveEvidence(unit, ev => ({ ...ev, unsafe: verdict.unsafe }))
    if (!this.hostFields.measured.unsafe) { this.setHost({ measured: { ...this.hostFields.measured, unsafe: true } }); this.saveLater() }
    return verdict.problem
  }

  /**
   * The whole-program differential run (B.2 integration, S3-2): every verified or integrated unit's
   * target harness, run by the engine. Golden adapters only; test-suite adapters have the carried tests.
   */
  async wholeDifferential(signal: AbortSignal): Promise<{ ok: boolean; failed: string[] }> {
    const failed: string[] = []
    for (const unit of this.plan?.units ?? []) {
      if (unit.kind !== 'body' || !['verified', 'integrated'].includes(this.stateOf(unit.id))) continue
      if (this.noSourceToolchain()) continue
      const result = await this.goldenRun(unit, signal)
      if (signal.aborted) throw new Error('The call was cancelled; nothing was recorded.')
      if (!result.ok) failed.push(`${unit.id}: ${result.transient ?? describe(result.mismatch)}`)
    }
    const ok = failed.length === 0
    this.setHost({ lastWholeDifferential: { ok, at: iso(this.deps.now()), failed: failed.slice(0, 20) } })
    await this.save()
    return { ok, failed }
  }

  // ---- role agents -----------------------------------------------------------------------------------

  /**
   * The `UnitWorkers` of one unit: role agents through `startActivation`, builds confined, evidence
   * measured by the engine. The unit holds its target files from its translation through its build
   * and the engine's check (R3-1), so a unit sharing a file never writes while the check runs; the
   * hashes of a passing check are taken while they are held, and when a sibling moved the files
   * before the unit is verified the check runs again.
   */
  private unitWorkers(unit: PlanUnit, generation: number): UnitWorkers {
    const check = (): void => {
      if (generation !== this.generation) throw new Halted('The campaign was stopped')
      if (this.pausedByPerson) throw new Halted('Paused by the person; the unit returns to its last durable state')
      if (this.stateOf(unit.id) === 'parked') throw new Halted('The unit was parked')
    }
    const skeleton = unit.kind === 'skeleton'
    const hold = (): Promise<void> => this.targets.acquire(unit.id, this.targetsOf(unit), check)
    const failed = (input: string, expected: string, got: string): { ok: false; mismatch: CaseMismatch } => ({ ok: false, mismatch: { input, expected: clip(expected, 200), got: clip(got, 400) } })
    /** The unit's target files relative to the target root (what its build gets as `BuildContext.files`). */
    const ownFiles = (): string[] => this.targetsOf(unit).map(t => (this.record.targetRoot === '.' ? t : t.slice(this.record.targetRoot.length + 1)))
    /**
     * The engine's own check of the unit on the target files it holds: the static figures, then the
     * carried suite or the golden run. A passing check keeps the target hashes of that moment.
     * `explain`: a measured difference goes to the verifier (not on the re-run before verified).
     */
    const engineCheck = async (explain: boolean): Promise<{ ok: boolean; mismatch: CaseMismatch | null }> => {
      // S2-4: unsafe blocks and mapping rules, measured against the budget.
      const statics = await this.staticCheck(unit)
      check()
      if (statics !== null) return failed(STATIC_CHECKS_INPUT, `at most ${plural(this.record.unsafeBudget, 'unsafe block')}, each with a justification comment, and the mapping rules kept`, `${noEndPeriod(statics)}. ${this.adapter.unsafeRule}`)
      if (this.adapter.harness === 'test-suite') {
        await this.ensureSuiteBaseline()
        check()
        // R2-7: no verdict without the count of the untranslated code (tried again later, not an attempt).
        if (this.needsBaseline()) throw new TransientFailure('The carried tests have not been measured on the untranslated code yet')
        const suite = await this.runSuite(this.session, this.abort.signal, unit.id)
        check()
        if (suite.out !== null && suite.out.infrastructure !== null) throw couldNotRun('The carried tests could not run', suite.out.infrastructure)
        // N1: the sandbox refused the runner's child processes: no attempt, no park; the campaign stops with the reason.
        if (suite.sandbox === true) throw new CampaignStop('setup', SUITE_SANDBOX_TEXT)
        await this.noteSuite(suite.counts)
        // S2-5: only the tests that reach this unit are its evidence; an untested unit stays static.
        const reaching = unit.tested ? Math.max(1, await this.testsReaching(unit)) : 0
        // R3-11: the translator's next prompt names the failing tests (or says how to read them), not the count alone.
        const failing = suite.ok ? '' : clip(suiteFailureText(suite.problem, suite.out), 400)
        await this.saveEvidence(unit, ev => ({ ...ev, tests: { carried: reaching, generated: ev.tests.generated, passed: suite.ok ? reaching : 0, failed: suite.ok ? 0 : reaching }, mismatches: suite.ok ? [] : [{ input: SUITE_INPUT, expected: 'every test passing', got: failing }] }))
        if (suite.ok) {
          // The whole suite passed on the current files: every verified unit still holds.
          await this.keepTargets((this.plan?.units ?? []).filter(u => u.kind === 'body' && ['verified', 'integrated'].includes(this.stateOf(u.id))))
          this.checked.set(unit.id, await this.targetHashes(unit))
          return { ok: true, mismatch: null }
        }
        return failed(SUITE_INPUT, 'every test passing', failing)
      }
      if (this.noSourceToolchain()) {
        // B.6: nothing was captured, so nothing is compared; the unit is "static only", never stronger.
        await this.saveEvidence(unit, ev => ({ ...ev, golden: { matched: 0, total: 0 }, mismatches: [] }))
        this.checked.set(unit.id, await this.targetHashes(unit))
        return { ok: true, mismatch: null }
      }
      const result = await this.goldenRun(unit, this.abort.signal)
      check()
      if (result.transient !== null) throw couldNotRun('The target harness could not run', result.transient)
      await this.saveEvidence(unit, ev => ({ ...ev, golden: { matched: result.matched, total: result.total }, mismatches: result.mismatch === null ? [] : [result.mismatch] }))
      if (result.ok) {
        this.diagnoses.delete(unit.id)
        this.checked.set(unit.id, await this.targetHashes(unit))
        return { ok: true, mismatch: null }
      }
      if (explain && result.mismatch !== null && result.total > 0) {
        // The verifier only reads: the files go back to the units waiting for them meanwhile.
        this.targets.release(unit.id)
        await this.diagnose(unit, result.mismatch)
      }
      return { ok: false, mismatch: result.mismatch ?? { input: 'the target harness', expected: 'every case matching', got: `${result.matched} of ${result.total} matching` } }
    }
    return {
      capture: async () => {
        check()
        if (skeleton) {
          await this.writeSkeleton(unit)
          return { pairs: 0 }
        }
        // The carried test suite is the equivalence check (test-suite harness): nothing to capture.
        // No source toolchain: no capture by execution; the unit ends at "static" (B.6).
        if (this.adapter.harness === 'test-suite' || this.noSourceToolchain()) return { pairs: 0 }
        await this.runRole('campaign-test-author', unit, capturePrompt(this, unit), SCHEMAS.capture)
        check()
        // The engine counts the cases and runs the source harness itself: expected outputs must be the source's.
        const goldenDir = this.unitFolder(unit, 'golden')
        const harnessDir = this.unitFolder(unit, 'harness')
        const parsed = await this.parseUnitCases(unit)
        if (parsed.cases.length === 0 && parsed.bad === 0) throw new ContentFailure(`The test author wrote no golden case to ${goldenDir}/${CASES_FILE}`)
        // R3-2: a line that is not a case (not JSON, a bare NaN in the wrong place, a field twice, more
        // than the limit) fails the capture; it is never dropped.
        if (parsed.problems.length > 0) throw new ContentFailure(clip(`The golden cases file ${goldenDir}/${CASES_FILE} has problems: ${parsed.problems.slice(0, 3).join('; ')}`, 400))
        let cases = parsed.cases
        const source = await this.harnessOf(unit, 'source')
        if (source === null) throw new ContentFailure(`The test author wrote no source harness (${harnessDir}/source.py, .js, .mjs or .cjs)`)
        const target = await this.harnessOf(unit, 'target')
        if (target === null) throw new ContentFailure(`The test author wrote no target harness (${harnessDir}/target.py, .js, .mjs or .cjs)`)
        // R2-2: no harness file may read the expected values, and no compiled module may stand in for one.
        const folderProblem = await this.harnessFolderProblem(unit)
        if (folderProblem !== null) throw new ContentFailure(folderProblem)
        // R3-6: the source harness runs the unit's own source files and the target harness its target
        // files: each names them. A harness that names neither runs its own copy of the logic.
        if (!namesFile(await this.readRel(source) ?? '', unit.files)) {
          throw new ContentFailure(clip(`The source harness ${source} does not name a source file of the unit (${unit.files.join(', ')}): it must load and run the source itself, not its own copy of the logic`, 400))
        }
        if (!namesFile(await this.readRel(target) ?? '', this.targetsOf(unit))) {
          throw new ContentFailure(clip(`The target harness ${target} does not name a target file of the unit (${this.targetsOf(unit).join(', ')}): it must load and run the translated unit`, 400))
        }
        // Pass 5 R4-4: cases written without "expected" are filled from the engine's own source run
        // (no hand copy of outputs cut at 4,000 characters), and the file is written back before the hash.
        if (cases.some(c => c.unfilled === true)) {
          const first = await this.runHarness(unit, source, 'source', cases, this.abort.signal, false)
          check()
          if (first.infrastructure !== null) throw couldNotRun('The source harness could not run', first.infrastructure)
          if (first.code !== 0) throw new ContentFailure(clip(`The source harness failed (exit ${String(first.code)}): ${tail(first.stderr, 300)}`, 400))
          const filled = fillExpected(cases, first.stdout)
          if (filled.problems.length > 0) throw new ContentFailure(clip(`The expected values could not be filled from the source harness: ${filled.problems.slice(0, 2).join('; ')}`, 400))
          await writeInside(this.deps.files, this.workspace, `${goldenDir}/${CASES_FILE}`, casesText(filled.cases))
          const again = await this.parseUnitCases(unit)
          if (again.problems.length > 0) throw new ContentFailure(clip(`The filled golden cases file has problems: ${again.problems.slice(0, 3).join('; ')}`, 400))
          cases = again.cases
        }
        // The golden and harness files as written: no harness run may change them (S2-1). Hashed
        // first, then merged in one synchronous step below: units capture in parallel.
        const goldenHash = await this.goldenHash(unit)
        const outputHint = buildOutputHint(harnessLayout(this.relDir, unitDirOf(unit.id)))
        const unchanged = async (what: string): Promise<void> => {
          if (await this.goldenHash(unit) !== goldenHash) throw new ContentFailure(clip(`The ${what} harness run changed the golden or harness files during the capture. ${outputHint}`, 400))
        }
        const out = await this.runHarness(unit, source, 'source', cases, this.abort.signal, false)
        check()
        await unchanged('source')
        if (out.infrastructure !== null) throw couldNotRun('The source harness could not run', out.infrastructure)
        if (out.code !== 0) throw new ContentFailure(clip(`The source harness failed (exit ${String(out.code)}): ${tail(out.stderr, 300)}`, 400))
        const compared = compareCases(this.adapter, cases, out.stdout, toleranceOf(this.record.policy))
        if (compared.matched !== compared.total || compared.first !== null) throw new ContentFailure(`The golden cases do not hold what the source produces: ${describe(compared.first)}`)
        // R2-2: before the unit is translated the target harness must not match: it has to run the
        // translated target (not the source, not a copy of the expected values). R3-6: when the check
        // cannot run or cannot tell, the unit's notes say so.
        // Pass 5 R4-5: it runs for every unit with no translation attempt of its own yet, even when a
        // sibling's code already sits in the shared target file (this unit's part is still a stub
        // there), with the unit's target files held so a sibling mid-write cannot make it pass.
        // A translator that already started for this unit (the ledger's attempt count; a unit queued
        // again after a park) may have left its translation in the target although no result was
        // recorded, so a match then proves nothing against the harness: only an untranslated target is checked.
        let nullCheck: NullCheck = 'skipped'
        const started = (this.fold?.units.get(unit.id)?.attempt ?? 0) > 0 || (this.evidence.get(unit.id)?.attempts ?? 0) > 0
        if (!started || await this.untranslated(unit)) {
          await hold()
          try {
            const pre = await this.runHarness(unit, target, 'target', cases, this.abort.signal, true)
            check()
            await unchanged('target')
            nullCheck = pre.infrastructure === null ? 'ran' : 'could-not-tell'
            if (pre.infrastructure === null && pre.code === 0) {
              const before = compareCases(this.adapter, cases, pre.stdout, toleranceOf(this.record.policy))
              if (before.total > 0 && before.matched === before.total && before.first === null) {
                // R3-12 c: a stub returns zero, false or nothing, so cases whose expected values are all
                // such defaults match it honestly; the check then proves nothing either way.
                if (!cases.every(c => isDefaultValue(c.expected))) throw new ContentFailure(`The target harness matches every case before ${unit.name} is translated, so it does not run the translated target in ${this.targetsOf(unit).join(', ')}`)
                nullCheck = 'could-not-tell'
                await this.addNote(unit.id, 'The check that the target harness runs the translated code could not tell: every expected value is a default (zero, false, empty) that an untranslated stub also returns.')
              }
            }
          } finally {
            this.targets.release(unit.id)
          }
        } else {
          await this.addNote(unit.id, 'The check that the target harness runs the translated code did not run: the unit was already translated when it was captured again.')
        }
        this.setHost({ nullChecks: { ...this.hostFields.nullChecks, [unit.id]: nullCheck } })
        this.saveLater()
        this.integrity = { ...this.integrity, golden: { ...this.integrity.golden, [unit.id]: goldenHash } }
        await this.saveIntegrity()
        // H3-14: the null check outcome is part of the unit's evidence too, so the unit route returns it.
        const nullOutcome = nullCheck
        await this.saveEvidence(unit, ev => ({ ...ev, golden: { matched: 0, total: cases.length }, mismatches: [], nullCheck: nullOutcome }))
        this.captureRefusals.delete(unit.id)
        this.mismatchesSeen.delete(unit.id)
        return { pairs: cases.length }
      },
      translate: async (_id, context) => {
        check()
        await hold()
        await this.ensureBaseline(unit)
        const started = this.deps.now()
        const shown = context.mismatch?.mismatch ?? null
        if (shown !== null && !CHECK_INPUTS.has(shown.input)) {
          const list = this.mismatchesSeen.get(unit.id) ?? []
          if (!list.some(m => m.input === shown.input && m.expected === shown.expected)) this.mismatchesSeen.set(unit.id, [...list, { input: shown.input, expected: shown.expected }].slice(-10))
        }
        await this.runRole('campaign-translator', unit, translatePrompt(this, unit, context, this.diagnoses.get(unit.id) ?? null), SCHEMAS.translate)
        await this.saveEvidence(unit, ev => ({ ...ev, attempts: ev.attempts + 1, durationMs: ev.durationMs + Math.max(0, this.deps.now() - started) }))
      },
      build: async (_id, mode) => {
        check()
        await hold()
        const files = ownFiles()
        const spec = this.adapter.build(this.buildContext(mode, files))
        const translator = this.lastTranslator.get(unit.id)
        const session = (translator !== undefined ? this.deps.host.agentOf(translator)?.session : undefined) ?? this.session
        const signal = this.abort.signal
        const out = await this.deps.lock.run(this.targetFolder(), () => this.exec(spec, session, signal))
        // Stopped or paused meanwhile: no evidence is written after the cancel.
        check()
        // A build that could not run at all is nobody's compile error (tried again, not an attempt).
        if (out.infrastructure !== null) throw couldNotRun('The build could not run', out.infrastructure)
        // R3-8: a failure outside every unit's files stops the campaign; no repair round is spent on it.
        const setup = this.setupProblem(unit, out, mode, files)
        if (setup !== null) throw new CampaignStop('setup', setup)
        await this.saveEvidence(unit, ev => ({ ...ev, compileRounds: ev.compileRounds + 1 }))
        return toOutput(out)
      },
      // R3-7: a whole-project build check judges the unit on its own files (`judgeBuild`).
      targetFiles: () => ownFiles(),
      equivalence: async () => {
        check()
        if (skeleton) {
          this.targets.release(unit.id)
          return { ok: true, mismatch: null }
        }
        // R3-1: the unit's target files stay held (or are taken again after a restart) while the engine checks them.
        await hold()
        // B.5: the source changed since the capture: the unit is stale and is captured again.
        const changed = (await this.changedSources([unit])).get(unit.id)
        if (changed !== undefined) throw new StaleUnit('The source changed after this unit was captured', changed)
        // S2-1, S3-3, R3-3: the oracle is the one approved; a change holds the campaign and costs no unit an attempt.
        if (await this.oracleHold() !== null) throw new Halted('The checks the campaign was approved with changed; the campaign is held and the unit returns to its last durable state')
        // R2-1 of pass 5: the unit's target files exist and hold a translation.
        const missing = await this.targetProblem(unit)
        if (missing !== null) return failed('the target files', `${this.targetsOf(unit).join(', ')} written by the translator`, missing)
        return engineCheck(true)
      },
      review: async () => {
        check()
        this.targets.release(unit.id)
        if (skeleton) return { ok: true, findings: [] }
        // Pass 5 R4-7: a translation that returns the expected value of an earlier failing input as a
        // constant (or branches on that input) is refused by the engine itself, before any reviewer.
        const seen = this.mismatchesSeen.get(unit.id) ?? []
        if (seen.length > 0) {
          const read = async (files: readonly string[]): Promise<string> => (await Promise.all(files.map(f => this.deps.files.read(join(this.workspace, f))))).map(t => t ?? '').join('\n')
          const hits = literalHits(await read(this.targetsOf(unit)), await read(unit.files), seen)
          if (hits.length > 0) return { ok: false, findings: hits }
        }
        let findings: string[] = []
        for (let tries = 1; ; tries++) {
          const result = await this.runRole('campaign-reviewer', unit, reviewPrompt(this, unit, seen), SCHEMAS.review)
          const s = (result.structured ?? {}) as { ok?: unknown; findings?: unknown }
          // L5-aw1: a weak reviewer lists the checks that passed too; only defects are findings, so the
          // return note and the translator's next prompt start with a real one.
          findings = realFindings(s.findings)
          if (s.ok === true) break
          if (findings.length > 0) return { ok: false, findings }
          // R3-13: a rejection that names no defect gives the translator nothing to change. It is the
          // reviewer's failed answer, not a finding against the unit: a new reviewer reads the same
          // files, and no translation and no review rejection is spent on it. After the last try it
          // is a failed step of the agent (counted like an answer with no result).
          if (tries >= EMPTY_REVIEW_TRIES) throw new ContentFailure('The reviewer rejected the unit without naming a defect')
          check()
        }
        // R3-1: the files were free during the review. When a unit sharing one wrote it meanwhile,
        // the check runs again on the files as they are now, held, before the unit is verified.
        const at = this.checked.get(unit.id)
        if (at !== undefined) {
          const now = await this.targetHashes(unit)
          if (Object.entries(now).some(([file, hash]) => at[file] !== hash)) {
            check()
            await hold()
            if (await this.oracleHold() !== null) throw new Halted('The checks the campaign was approved with changed; the campaign is held and the unit returns to its last durable state')
            const problem = await this.targetProblem(unit)
            const again = problem !== null ? failed('the target files', 'written by the translator', problem) : await engineCheck(false)
            check()
            // Not this unit's attempt: a sibling's edit broke it. It is translated again later.
            if (!again.ok) throw new TransientFailure(clip(`A unit that shares ${this.targetsOf(unit).join(', ')} changed it after this unit was checked, and the unit no longer passes (${describe(again.mismatch)}); it is translated again`, 300))
          }
        }
        return { ok: true, findings }
      },
      record: async event => {
        // The unit moved elsewhere meanwhile (parked by the orchestrator or its agent): stop here.
        if (this.stateOf(unit.id) !== event.from) throw new Halted('The unit was moved by someone else')
        // A unit captured ahead goes on to its translation only when its dependencies settled meanwhile.
        if (this.ahead.has(unit.id) && event.from === 'captured') {
          // H3-4: where units share a target file a parked dependency leaves its stub there, so this
          // unit is never translated against it: it rests at captured and the next pump parks it as
          // "Waits for" (parkWaiting), which Check again brings back with its dependency.
          if (this.cascades() && unit.deps.some(dep => this.stateOf(dep) === 'parked')) throw new CaptureAhead()
          if (!this.depsSettled(unit)) throw new CaptureAhead()
          this.ahead.delete(unit.id)
        }
        // Translating, compiling and the engine's check hold the unit's target files (the ledger shows
        // only the holder as translating); any other state gives them back.
        const holds = event.to === 'translating' || event.to === 'compiling' || event.to === 'equivalence'
        if (holds) await hold()
        await this.recordEvent({ ...event, evidenceRef: event.evidenceRef ?? (this.evidence.has(unit.id) ? CampaignStore.evidenceRef(unit.id) : null) })
        // S2-3, R3-1: the target files as they were at the passing check (taken while the unit held
        // them), so an edit of a shared file after it is noticed; a unit with no such check hashes now.
        if (event.to === 'verified') {
          const at = this.checked.get(unit.id)
          this.checked.delete(unit.id)
          if (at === undefined || skeleton) await this.keepTargets([unit])
          else {
            this.integrity = { ...this.integrity, targets: { ...this.integrity.targets, [unit.id]: at } }
            await this.saveIntegrity()
          }
        }
        if (!holds) this.targets.release(unit.id)
        // R3-3: a unit the loop itself parked (not equivalent, static checks, review rejections, no
        // compile, an offline package) keeps no unproven twin either, as with a park by `park()`.
        if (event.to === 'parked') await this.dropUnproven(unit.id)
        // The module skeleton as its unit left it: a body target still equal to it was never translated (R2-1, R2-2).
        if (event.to === 'verified' && skeleton) await this.noteSkeleton(unit)
        // R3-8: a unit parked for the project setup (the loop's `PARK_SETUP`) is the campaign's stop,
        // not one park per unit: the next units would fail the same way.
        if (event.to === 'parked' && (event.note ?? '').startsWith(PARK_SETUP)) {
          await this.stopWith('setup', clip(`The target project is not set up for the translated files, so no translator can fix it.${noEndPeriod(event.note ?? '') === '' ? '' : ` ${noEndPeriod(event.note ?? '')}.`} Fix the project setup, then check again.`, 400))
        }
      },
      fetched: async () => {
        const ecosystem = this.adapter.ecosystem
        if (ecosystem === null) return
        const spec = this.adapter.build(this.buildContext('fetch'))
        await this.saveEvidence(unit, ev => ({ ...ev, network: [...ev.network, fetchRecord(ecosystem, spec.argv, iso(this.deps.now()))].slice(-50) }))
      },
      now: () => iso(this.deps.now()),
      actor: role => this.live.get(unit.id) ?? `engine:${role}`,
    }
  }

  /**
   * After a measured difference, the verifier explains it for the translator's next attempt. Its
   * words never enter the evidence; a failure of the explanation is ignored (the measured
   * difference alone goes to the translator).
   */
  private async diagnose(unit: PlanUnit, mismatch: CaseMismatch): Promise<void> {
    try {
      const result = await this.runRole('campaign-verifier', unit, diagnosePrompt(this, unit, mismatch), SCHEMAS.diagnose)
      const s = (result.structured ?? {}) as { cause?: unknown; fix?: unknown }
      const text = [typeof s.cause === 'string' ? s.cause : '', typeof s.fix === 'string' ? s.fix : ''].filter(Boolean).join(' ')
      if (text !== '') this.diagnoses.set(unit.id, clip(text, 600))
    } catch (error) {
      if (error instanceof Halted || error instanceof CampaignStop) throw error
    }
  }

  /** The skeleton unit's stubs (the adapter's honest scaffolds), written inside the target root. */
  private async writeSkeleton(unit: PlanUnit): Promise<void> {
    await this.loadIndex()
    const defs = this.index?.definitions.filter(d => unit.files.includes(d.file)) ?? []
    const edits = this.adapter.skeleton({
      module: unit.module,
      target: this.adapter.targetPath(unit.module, unit.files.find(f => !/\.(h|hh|hpp|hxx)$/u.test(f)) ?? unit.files[0] ?? unit.module),
      functions: defs.map(d => ({ name: d.name, container: d.container, signature: d.signature, params: d.arity[0] })),
      types: this.index?.types.filter(t => unit.files.includes(t.file)).map(t => t.name) ?? [],
    })
    const root = this.record.targetRoot === '.' ? '' : `${this.record.targetRoot}/`
    const skeletons: Record<string, string> = {}
    for (const edit of edits) {
      await writeInside(this.deps.files, this.workspace, `${root}${edit.path}`, edit.text)
      skeletons[`${root}${edit.path}`.replace(/\\/gu, '/')] = textHash(edit.text)
    }
    this.integrity = { ...this.integrity, skeleton: { ...this.integrity.skeleton, ...skeletons } }
    await this.saveIntegrity()
  }

  /** The skeleton unit was verified: its target files as they are now are the module skeleton the body units start from. */
  private async noteSkeleton(unit: PlanUnit): Promise<void> {
    const computed: Record<string, string> = {}
    for (const file of this.targetsOf(unit)) {
      const text = await this.readRel(file)
      if (text !== null) computed[file] = textHash(text)
    }
    this.integrity = { ...this.integrity, skeleton: { ...this.integrity.skeleton, ...computed } }
    await this.saveIntegrity()
  }

  /** campaign_run results of a unit (an audit trail; the engine's own runs are the evidence). */
  readonly harnessRuns = new Map<string, HarnessRun[]>()
  noteHarnessRun(unit: string, agentId: string, command: 'test' | 'harness', ok: boolean): void {
    const list = this.harnessRuns.get(unit) ?? []
    list.push({ ok, at: this.deps.now(), agentId, command })
    this.harnessRuns.set(unit, list.slice(-20))
  }

  /** Settles when every finished child's drain has settled (its slot is free again). */
  private async drained(): Promise<void> {
    if (this.draining.size > 0) await Promise.allSettled([...this.draining])
  }

  private sleep(ms: number): Promise<void> {
    return new Promise<void>(resolve => { this.timer(() => resolve(), ms) })
  }

  /**
   * Start one role agent for a unit (B.4): `startActivation` with `delivery: 'caller'`, the role's
   * persona, `maxDepth: 1`, an allow list of file tools (so no agent spawning, no shell and no tool
   * outside the write-scope pipeline, R3-9), an output schema; tagged at once with a
   * `plugin:aidlc/agent` record so the map shows it; released with `drainChildren` when done. No
   * free slot: the drains of finished children are awaited and the start is tried again (P3-6).
   */
  async runRole(role: CampaignRole, unit: PlanUnit, prompt: string, schema: Record<string, unknown>): Promise<RoleResult> {
    const subagents = this.deps.subagents
    const parent = this.rootAgent()
    if (subagents === null || parent === undefined) throw new TransientFailure('No agent can be started: the session is not live or the subagent service is missing')
    const info = ROLE_TABLE[role]
    // R3-9: the role gets the file tools it needs and nothing else (no shell, no agents, no MCP tool,
    // no schedule), as an allow list. When the session's tools cannot be confirmed, no agent starts.
    const exists = this.deps.toolExists
    const toolFilter = roleToolFilter(role, exists === undefined ? undefined : name => exists(parent, name))
    if (toolFilter === null) throw new CampaignStop('agents', AGENT_TOOLS_TEXT)
    const generation = this.generation
    let activation: ActivationLike | undefined
    for (let attempt = 0; activation === undefined; attempt++) {
      await this.drained()
      if (generation !== this.generation || this.abort.signal.aborted) throw new Halted('The campaign was stopped')
      try {
        activation = await subagents.startActivation({
          provider: 'spawn', label: clip(`${info.display}: ${unit.name}`, 80), delivery: 'caller', signal: this.abort.signal,
          request: {
            parent, prompt: [{ type: 'text', text: prompt }], persona: info.persona,
            toolFilter: { allow: [...toolFilter.allow] },
            outputSchema: schema, maxDepth: 1,
          },
        })
      } catch (error) {
        const code = errorCode(error)
        const message = clip(error instanceof Error ? error.message : String(error), 200)
        if (code !== null && CAPACITY_CODES.has(code)) {
          if (attempt >= 3) throw new CapacityFailure(`No agent slot was free for the ${info.display.toLowerCase()}: ${message}`)
          if (attempt > 0) await this.sleep(1_000 * attempt)
          continue
        }
        if ((code !== null && code.startsWith('gateway/')) || PROVIDER_TEXT.test(message)) throw new ProviderFailure(`${info.display} could not start: ${message}`)
        // L5-aw1, P3R4-1, R4-2: a start refused by the host (an output schema outside the enforced
        // subset, a tool filter, a persona) is refused before any model request: nothing a unit or a
        // model can fix. The campaign stops with one card and Check again; no attempt, no park.
        throw new CampaignStop('agents', startRefusedText(info.display, code, message))
      }
    }
    if (activation === undefined) throw new CapacityFailure(`No agent slot was free for the ${info.display.toLowerCase()}`)
    const agentId = String(activation.childId)
    this.activations.set(agentId, activation)
    this.starved.delete(unit.id)
    const rec = this.fold?.units.get(unit.id)
    const worker: RoleWorker = { agentId, role, unit: unit.id, module: unit.module, startedAt: this.deps.now(), runs: [] }
    this.workers.set(agentId, worker)
    this.live.set(unit.id, agentId)
    this.noteSlotWait(false)
    this.noteProgress()
    if (role === 'campaign-translator') this.lastTranslator.set(unit.id, agentId)
    this.deps.workerStarted?.(agentId)
    this.deps.host.append(this.session, 'plugin:aidlc/agent', {
      op: 'tag', agentId,
      tag: { agentId, role, display: info.display, glyph: info.glyph, station: clip(`module:${unit.module}`, 200), gate: 'implementation', attempt: Math.max(1, rec?.attempt ?? 1), retryOf: null, handoffFrom: null, unit: clip(unit.id, 200) },
    })
    this.touch()
    let result: ActivationResultLike
    // H3-3: the role agent has a deadline. The race is settled by the result or by the timer; the
    // result promise keeps both handlers, so a late rejection of a disposed agent is never unhandled.
    const deadlineMs = ROLE_DEADLINE_MS[role]
    let cancelDeadline: () => void = () => undefined
    const overdue = new Promise<'overdue'>(resolve => { cancelDeadline = this.deadlineTimer(() => resolve('overdue'), deadlineMs) })
    const outcome = activation.result.then(
      (value): { value: ActivationResultLike } | { error: unknown } => ({ value }),
      (error: unknown): { value: ActivationResultLike } | { error: unknown } => ({ error }),
    )
    try {
      const settled = await Promise.race([outcome, overdue])
      if (settled === 'overdue') {
        // Disposed and drained as stop() does, with its end record; after a stop the worker is gone already.
        if (this.workers.has(agentId)) {
          void activation.dispose().catch(() => undefined)
          this.deps.host.append(this.session, 'plugin:aidlc/agent', { op: 'end', agentId, outcome: 'failed' })
          this.release(parent, agentId, unit.id, activation)
        }
        if (this.abort.signal.aborted || generation !== this.generation) throw new Halted('The campaign was stopped')
        const minutes = Math.round(deadlineMs / 60_000)
        throw new RoleOverdue(`${info.display} did not finish within ${plural(minutes, 'minute')}`)
      }
      if ('error' in settled) throw settled.error
      result = settled.value
    } catch (error) {
      if (error instanceof RoleOverdue) throw new ContentFailure(error.message)
      if (error instanceof Halted) throw error
      // After a stop the worker is gone: stop() already wrote its end record and drained it.
      if (this.workers.has(agentId)) {
        this.deps.host.append(this.session, 'plugin:aidlc/agent', { op: 'end', agentId, outcome: 'failed' })
        this.release(parent, agentId, unit.id, activation)
      }
      if (this.abort.signal.aborted || generation !== this.generation) throw error
      const message = clip(error instanceof Error ? error.message : String(error), 300)
      throw failureKind(error) === 'capacity' ? new CapacityFailure(message) : PROVIDER_TEXT.test(message) ? new ProviderFailure(message) : new TransientFailure(message)
    }
    finally { cancelDeadline() }
    if (!this.workers.has(agentId)) throw new Halted('The campaign was stopped')
    const ok = result.stopReason === 'completed'
    this.deps.host.append(this.session, 'plugin:aidlc/agent', { op: 'end', agentId, outcome: ok ? 'done' : 'failed' })
    this.release(parent, agentId, unit.id, activation)
    const text = textOf(result.output)
    if (!ok) {
      const message = `${info.display} stopped (${result.stopReason})${result.diagnostic === undefined ? '' : `: ${clip(result.diagnostic, 200)}`}`
      const kind = resultFailure(result, text)
      throw kind === 'provider' ? new ProviderFailure(message) : kind === 'transient' ? new TransientFailure(message) : new ContentFailure(message)
    }
    if (result.structured === undefined) throw new ContentFailure(`${info.display} returned no structured result${text === '' ? '' : `: ${clip(text, 160)}`}`)
    return { ...result, agentId }
  }

  /** Release a finished child (drain at capacity, B.4): the slot frees when the drain settles. */
  private release(parent: AgentLike, agentId: string, unit: string, activation: { dispose(): Promise<void> }): void {
    this.workers.delete(agentId)
    this.activations.delete(agentId)
    if (this.live.get(unit) === agentId) this.live.delete(unit)
    this.noteProgress()
    const drain = (this.deps.subagents?.drainChildren(parent, [agentId]) ?? Promise.resolve()).catch(() => activation.dispose().catch(() => undefined))
    this.draining.add(drain)
    void drain.finally(() => this.draining.delete(drain))
    this.touch()
  }

  // ---- pause, resume, stop ------------------------------------------------------------------------

  /**
   * A person paused the run: stop claiming; in-flight role agents and builds are cancelled and
   * their units return to their last durable states (no tokens or build minutes after a pause).
   */
  pause(): void {
    this.pausedByPerson = true
    this.claiming = false
    this.pauses++
    this.abort.abort()
    this.abort = new AbortController()
    this.cancelWake()
    this.targets.wake()
    this.touch()
  }

  /** The run is running again: claim again when the stage is engine-owned. */
  resume(agent: AgentLike): void {
    this.pausedByPerson = false
    if (this.stage !== 'running' || this.readOnly) return
    this.claiming = this.hostFields.stop === null
    this.deps.goal.holdForEngine(agent, ENGINE_MESSAGES.inFlight(this.live.size))
    this.deps.goal.kick(agent)
    this.noteProgress()
    this.pump()
  }

  /**
   * After a restart (B.4a): claim again without a goal resume when the engine holds the goal. An
   * interrupted inventory is the host's to restart (it also writes the design run record).
   */
  restart(agent: AgentLike, autoResume: boolean): void {
    void agent
    if (this.stage !== 'running' || this.readOnly || !this.approved) return
    // Units go on from their durable states; the goal is never resumed here (it stays blocked by
    // the engine, or, after a decision round, the loop's own restart path resumes it).
    if (!autoResume) { this.pause(); return }
    this.claiming = this.hostFields.stop === null
    this.noteProgress()
    this.pump()
  }

  get isClaiming(): boolean { return this.claiming }
  get isPaused(): boolean { return this.pausedByPerson }

  /** An in-place refactor: nothing is translated, so no text of this campaign says so (R3-3). */
  get isRefactor(): boolean { return this.adapter.id === 'refactor:in-place' }

  /** Stop the campaign (B.1): cancelled, nothing deleted; running agents are disposed; the writer lock is given back. */
  async stop(): Promise<void> {
    this.generation++
    this.claiming = false
    this.abort.abort()
    this.cancelWake()
    const agent = this.rootAgent()
    for (const worker of [...this.workers.values()]) {
      const activation = this.activations.get(worker.agentId)
      void (activation?.dispose() ?? Promise.resolve()).catch(() => undefined)
      if (agent !== undefined) void this.deps.subagents?.drainChildren(agent, [worker.agentId]).catch(() => undefined)
      this.deps.host.append(this.session, 'plugin:aidlc/agent', { op: 'end', agentId: worker.agentId, outcome: 'failed' })
    }
    this.workers.clear()
    this.activations.clear()
    this.live.clear()
    this.targets.clear()
    this.notBefore.clear()
    this.slotWaitSince = null
    this.cancelSlotTimer()
    this.cancelStallTimer()
    this.cancelRetries()
    this.record = { ...this.record, stage: 'cancelled' }
    this.setHost({ stopped: true })
    await this.save()
    await this.dropLock()
    this.touch()
  }

  /** "start campaign" after a stop: back to the stage the plan reached. */
  async restartAfterStop(): Promise<CampaignStage> {
    // R3-1: a campaign that was stopped at the inventory (a tier stop) reads the code base again;
    // R3-2: so does one stopped while the inventory ran (its job ended with no plan).
    if (this.hostFields.stop?.code === 'tier') this.resetInventory()
    else if (this.plan === null) this.inventoryJob = null
    const stage: CampaignStage = this.plan === null ? 'inventory' : !this.approved ? 'design' : this.allSettled() ? 'integrating' : 'running'
    this.abort = new AbortController()
    this.record = { ...this.record, stage: stage === 'running' ? 'design' : stage }
    this.setHost({ stopped: false })
    await this.save()
    await this.takeLock()
    this.touch()
    return stage
  }

  /**
   * The engine's own check of the final target tree (N10, R3-5): the whole build, judged on the files
   * of the verified units (a parked unit's leftover never decides it), then the carried suite, or the
   * target harness of every verified unit. `unknown`: a step could not run (infrastructure, a cancel,
   * no baseline yet) or the tree moved during the check; `failed` names the units to translate again
   * (a golden difference) or, with none, a problem of the whole program.
   */
  private async finalCheck(signal: AbortSignal): Promise<{ outcome: 'ok' } | { outcome: 'unknown' } | { outcome: 'failed'; problem: string; units: string[] }> {
    const plan = this.plan
    if (plan === null) return { outcome: 'unknown' }
    const before = await this.targetTreeHash()
    const settled = plan.units.filter(u => u.kind === 'body' && ['verified', 'integrated'].includes(this.stateOf(u.id)))
    const spec = this.adapter.build(this.buildContext('offline'))
    const out = await this.deps.lock.run(this.targetFolder(), () => this.exec(spec, this.session, signal))
    if (signal.aborted || out.infrastructure !== null) return { outcome: 'unknown' }
    const files = settled.flatMap(u => this.targetsOf(u)).map(t => (this.record.targetRoot === '.' ? t : t.slice(this.record.targetRoot.length + 1)))
    const verdict = judgeBuild(this.adapter, toOutput(out), [...new Set(files)])
    const tree = await this.targetTreeHash()
    await this.noteWholeBuild(verdict.ok, tree === before ? tree : null)
    if (!verdict.ok) {
      const first = verdict.diagnostics.find(d => d.level === 'error')
      const quote = first === undefined ? tail(`${out.stdout}\n${out.stderr}`.trim(), 200) : `${first.file ?? ''}${first.line === null ? '' : `:${String(first.line)}`} ${first.message}`.trim()
      return { outcome: 'failed', problem: clip(`the whole build of the target fails: ${quote === '' ? `exit ${String(out.code)}` : quote}`, 300), units: [] }
    }
    if (this.adapter.harness === 'test-suite') {
      await this.ensureSuiteBaseline()
      if (this.needsBaseline()) return { outcome: 'unknown' }
      const suite = await this.runSuite(this.session, signal)
      if (signal.aborted || suite.problem === 'cancelled' || (suite.out !== null && suite.out.infrastructure !== null)) return { outcome: 'unknown' }
      await this.noteSuite(suite.counts)
      const after = await this.targetTreeHash()
      await this.noteWholeTest(suite.ok, after === before ? after : null)
      if (!suite.ok) return { outcome: 'failed', problem: clip(`the carried tests fail on the final target: ${suite.problem ?? 'tests failing'}`, 300), units: [] }
    } else if (!this.noSourceToolchain()) {
      const failed: string[] = []
      const notes: string[] = []
      for (const unit of settled) {
        const result = await this.goldenRun(unit, signal)
        if (signal.aborted || result.transient !== null) return { outcome: 'unknown' }
        if (!result.ok) { failed.push(unit.id); notes.push(`${unit.id}: ${describe(result.mismatch)}`) }
      }
      this.setHost({ lastWholeDifferential: { ok: failed.length === 0, at: iso(this.deps.now()), failed: notes.slice(0, 20) } })
      await this.save()
      if (failed.length > 0) return { outcome: 'failed', problem: clip(`the whole-program differential run found differences: ${notes.slice(0, 3).join('; ')}`, 300), units: failed }
    }
    if (await this.targetTreeHash() !== before) return { outcome: 'unknown' }
    return { outcome: 'ok' }
  }

  /**
   * The run finished (A11). The campaign is done only when (N10, R3-5) every unit is verified or
   * parked, the stage is integration, the oracle and the sources are unchanged, the engine's own
   * check of the final tree passes (`finalCheck`) and G-VAL passes; the person's kit waiver accepts
   * evidence that misses G-VAL or a failing whole-program check, never units still in work or
   * units that measurably differ. Verified units become integrated by that check (the engine ran
   * exactly what integration asks for). Otherwise false is returned, `doneProblem` says why, and
   * with `fresh` (a new finished record) the run is opened again so the work can go on: back to
   * its units with the goal held by the engine (B.4a), or back to integration with the goal
   * released. A check that could not run changes nothing and is tried again.
   */
  async markDone(waived = this.waived, fresh = false): Promise<boolean> {
    if (this.stage === 'done') return true
    this.doneWaivable = false
    this.takenBack = null
    if (this.readOnly || this.held) return false
    if (this.plan === null || this.fold === null) return false
    // N10: no done while units are in work, whatever G-VAL says about the share.
    if (!this.allSettled() || this.stage !== 'integrating') {
      const left = this.plan.units.filter(u => !['verified', 'integrated', 'parked'].includes(this.stateOf(u.id))).map(u => u.id)
      this.doneProblem = left.length > 0
        ? `${plural(left.length, 'unit')} ${left.length === 1 ? 'is' : 'are'} neither verified nor parked yet`
        : 'the campaign has not reached integration yet'
      if (this.stage === 'integrating') {
        // Units went back into work during integration: the engine owns them again.
        await this.backToUnits(left)
        return false
      }
      // Every unit settled while the stage is still "running": integration is entered first.
      if (left.length === 0 && this.stage === 'running') this.integrateLater()
      if (fresh) await this.reopen(this.stage === 'running' ? 'implementation' : 'design', `The run was closed before the campaign was done: ${noEndPeriod(this.doneProblem ?? '')}. The campaign goes on.`, this.stage === 'running')
      this.touch()
      return false
    }
    if (fresh) this.doneChecked = null
    // Checked once per ledger state and target tree: a body rebuild after a failing check does not
    // check (and rebuild) again; an edit of a target file, or a new finished record, does.
    const stamp = `${this.fold.applied}:${String(waived)}:${await this.targetTreeHash()}`
    if (this.doneChecked === stamp) return false
    this.doneChecked = stamp
    this.doneProblem = null
    // R3-3: the oracle as approved (every file read and hashed), or the campaign is held (its own card).
    const heldFor = await this.oracleHold(true)
    if (heldFor !== null) {
      this.doneProblem = 'the checks the campaign was approved with changed'
      // N14: a closed run is not left finished while the campaign is held: it is paused with the hold.
      if (fresh) this.appendRun({ state: 'paused', phase: 'validation', note: clip(`Campaign stopped: ${heldFor}`, 400) })
      return false
    }
    const stale = await this.checkSources(null)
    // R2-5: integrated (and verified) units whose target files moved since their check are checked
    // again by the engine; a unit that no longer holds goes back to be translated.
    const moved: PlanUnit[] = []
    for (const unit of this.plan.units) {
      if (unit.kind === 'body' && ['verified', 'integrated'].includes(this.stateOf(unit.id)) && await this.targetsMoved(unit)) moved.push(unit)
    }
    const outcome = moved.length > 0 ? await this.recheck(moved) : 'ok'
    const again = [
      ...moved.filter(unit => !['verified', 'integrated'].includes(this.stateOf(unit.id))).map(unit => unit.id),
      ...stale > 0 ? this.plan.units.filter(unit => this.stateOf(unit.id) === 'stale').map(unit => unit.id) : [],
    ]
    if (again.length > 0) {
      this.doneProblem = `${plural(again.length, 'unit')} must be translated or checked again`
      await this.backToUnits(again)
      return false
    }
    if (outcome === 'unknown') {
      // Fix 6: the check did not run; the units stay as they are and done is asked again later.
      this.doneChecked = null
      this.retryDoneLater()
      return false
    }
    // R3-5: the final tree, checked by the engine itself.
    const final = await this.finalCheck(this.abort.signal)
    if (final.outcome === 'unknown') {
      this.doneChecked = null
      this.retryDoneLater()
      return false
    }
    if (final.outcome === 'failed' && final.units.length > 0) {
      for (const id of final.units) {
        const unit = this.unit(id)
        if (unit !== undefined) await this.failVerified(unit, clip(`The check of the final target found this unit different: ${final.problem}; the unit is translated again`, 400))
      }
      this.doneProblem = final.problem
      await this.backToUnits(final.units)
      return false
    }
    if (final.outcome === 'failed' && !waived) {
      this.doneProblem = final.problem
      this.doneWaivable = true
      if (fresh) await this.reopen('validation', clip(`Checked before done: ${noEndPeriod(final.problem)}. Integration goes on.`, 400), false)
      this.touch()
      return false
    }
    const gval = await this.checkGval()
    if (!gval.pass && !waived) {
      // The G-VAL card and the host's card carry the findings (`hostFields.gval`).
      this.doneWaivable = true
      // N14: the closed run is opened again, so the pane never shows Done beside the G-VAL card.
      if (fresh) await this.reopen('validation', clip(`Checked before done: G-VAL does not pass yet: ${gval.findings.join('; ')}. Integration goes on.`, 400), false)
      this.touch()
      return false
    }
    // The engine's check of the final tree is what integration asks for: the verified units are integrated.
    await this.integrate(this.plan.units.filter(u => this.stateOf(u.id) === 'verified').map(u => u.id), 'engine')
    this.doneProblem = null
    this.record = { ...this.record, stage: 'done' }
    this.claiming = false
    await this.save()
    await this.dropLock()
    this.touch()
    return true
  }

  /**
   * The loop asks before it writes the finished record of this campaign's run (P3R4-2, N14, N15:
   * `registerCampaignDoneCheck`): done, or why not and whether only G-VAL (or the whole-program
   * check, which the waiver also accepts) stands in the way. A check that could not run says so and
   * is tried again; the run is not finished meanwhile.
   */
  async checkDone(): Promise<{ done: true } | { done: false; problem: string; waivable: boolean }> {
    if (this.stage === 'done') return { done: true }
    this.doneChecked = null
    if (await this.markDone(this.waived, false)) return { done: true }
    const gval = this.hostFields.gval
    const problem = this.doneProblem ?? this.takenBack
      ?? (gval !== null && !gval.pass ? `G-VAL does not pass yet: ${gval.findings.join('; ')}` : 'the check of the final target could not run yet; it is tried again shortly')
    return { done: false, problem: clip(problem, 300), waivable: this.doneWaivable && this.stage === 'integrating' }
  }

  /**
   * The run was closed (a finished record) while the campaign is not done: it is a running run again,
   * so the orchestrator gets rounds (integration: the goal is released) or the engine goes on with
   * the units (the goal held, B.4a). The note has a fixed lead (R3-1).
   */
  private async reopen(phase: 'design' | 'implementation' | 'validation', note: string, engineOwned: boolean): Promise<void> {
    this.appendRun({ state: 'running', phase, note: clip(note, 400) })
    const agent = this.rootAgent()
    if (agent === undefined) return
    this.deps.goal.ensure(agent, 0, true)
    if (engineOwned) {
      this.claiming = !this.pausedByPerson && this.hostFields.stop === null
      this.deps.goal.holdForEngine(agent, ENGINE_MESSAGES.inFlight(this.live.size))
      this.pump()
    } else if (phase === 'validation') this.deps.goal.release(agent)
  }

  /**
   * Fix 5: units must be checked or translated again after the run finished: the run is running
   * again (a run record names the units, so a reopen loads the campaign), the goal is held by the
   * engine while the units are in flight, and the engine claims.
   */
  private async backToUnits(ids: readonly string[]): Promise<void> {
    const shown = ids.slice(0, 6).join(', ')
    const note = clip(`Checked again before done: ${shown}${ids.length > 6 ? ` and ${plural(ids.length - 6, 'more unit')}` : ''} must be translated or checked again`, 400)
    this.record = { ...this.record, stage: 'running' }
    this.claiming = !this.pausedByPerson && this.hostFields.stop === null
    await this.save()
    this.appendRun({ state: 'running', phase: 'implementation', note })
    // N16: the engine owns the units again: the "not done" problem goes with the stage it was about.
    this.takenBack = this.doneProblem
    this.doneProblem = null
    const agent = this.rootAgent()
    if (agent !== undefined) {
      this.deps.goal.ensure(agent, 0, true)
      this.deps.goal.holdForEngine(agent, ENGINE_MESSAGES.inFlight(this.live.size))
    }
    this.touch()
    this.pump()
  }

  /** Ask for the done check again after a backoff (one timer): a body rebuild runs it. */
  private retryDoneLater(): void {
    if (this.doneRetry !== null) return
    let fired = false
    const cancel = this.timer(() => { fired = true; this.doneRetry = null; this.touch() }, CONTENT_RETRY_MS)
    if (!fired) this.doneRetry = cancel
  }

  // ---- the pane's block ---------------------------------------------------------------------------

  /** The contract `Campaign` block; rebuilt only when something changed (identity kept otherwise). */
  campaignBlock(): CampaignBlock | null {
    if (this.stage === 'cancelled') return null
    if (!this.dirty && this.block !== null) return this.block
    const plan = this.plan ?? { v: 1 as const, modules: [], units: [], waves: [], stats: { definitions: 0, units: 0, skeletons: 0, cycles: 0, oversized: 0, macroHeavy: 0, tested: 0, lines: 0, external: 0 } }
    const fold = this.fold ?? initialFold([], iso(this.deps.now()))
    const files = blockFileCount(this.plan, this.record.index.summary?.files ?? this.record.detection?.files ?? 0)
    const tier = this.record.index.primary
    const suite = this.hostFields.suite
    const built = buildCampaignBlock({
      id: this.id, stage: this.isPaused && this.stage === 'running' ? 'paused' : this.stage, pair: this.record.pair, files, plan, fold, evidence: this.evidence, live: this.live,
      unsafeBudget: this.record.unsafeBudget, indexTier: tier === null ? null : { tier: tier.tier, label: tier.label || TIER_LABELS[tier.tier] },
      liveVerified: liveVerified(this.adapter.id), lintTool: this.adapter.lintTool, bridge: this.adapter.bridge,
      eta: etaMinutes(fold.verifications, plan.units.filter(u => u.kind === 'body' && !['verified', 'integrated', 'parked'].includes(fold.units.get(u.id)?.state ?? 'queued')).length),
      at: iso(this.deps.now()),
      // S2-5: the carried suite counted once, not once per unit.
      suiteTests: suite === null ? null : suite.passed + suite.failed,
      // R3-10: unsafe and lint read "not measured yet" (null) until the engine measured them once,
      // and a pair that captures nothing never draws Captured as running or passed.
      measured: this.hostFields.measured,
      captures: this.adapter.harness !== 'test-suite' && !this.noSourceToolchain(),
    })
    // R2-1: the unsafe meter (the worst done unit against the limit per unit), the units over the
    // limit and the repair round limit (mockup: "1 of 8 blocks", "repair round 3 of 6"). Null while
    // nothing was measured, as `used` is.
    let block: CampaignBlock = built
    if (block.unsafe.worst === undefined || block.repair_rounds === undefined) {
      const measured = this.hostFields.measured.unsafe
      let worst = 0
      let over = 0
      for (const unit of plan.units) {
        const blocks = this.evidence.get(unit.id)?.unsafe?.blocks
        if (unit.kind !== 'body' || blocks === undefined) continue
        if (blocks > this.record.unsafeBudget) over++
        const state = fold.units.get(unit.id)?.state
        if ((state === 'verified' || state === 'integrated') && blocks > worst) worst = blocks
      }
      block = {
        ...block,
        unsafe: { ...block.unsafe, worst: block.unsafe.worst !== undefined ? block.unsafe.worst : measured ? worst : null, over: block.unsafe.over !== undefined ? block.unsafe.over : measured ? over : null },
        repair_rounds: block.repair_rounds !== undefined ? block.repair_rounds : DEFAULT_BUDGET.repairRounds,
      }
    }
    this.block = block
    this.dirty = false
    return block
  }

  /** Counts the Now card and the reminder use (the block's own numbers, so they agree, 11.11). */
  counts(): { verified: number; total: number; inFlight: number; parked: number; working: number } {
    const block = this.campaignBlock()
    if (block === null) return { verified: 0, total: 0, inFlight: 0, parked: 0, working: 0 }
    const total = block.modules.reduce((s, m) => s + m.total, 0)
    return { verified: block.totals.verified + block.totals.integrated, total, inFlight: block.active.length, parked: block.totals.parked, working: this.workers.size }
  }

  /** Ledger state of the units (for `campaign_status`). */
  durable(id: string): UnitState { return this.fold?.units.get(id)?.durable ?? 'queued' }
  isDurable(state: UnitState): boolean { return DURABLE.has(state) }
}

/**
 * The size and modification time of a campaign file as one key ('' when missing), R2-8. Without a
 * stat port the text is read and its length and hash stand in.
 */
async function statKey(files: CampaignFiles, dir: string, rel: string): Promise<string> {
  const path = join(dir, rel)
  if (files.stat !== undefined) {
    const info = await files.stat(path).catch(() => null)
    return info === null ? '' : `${String(info.size)}:${String(info.mtimeMs)}`
  }
  const text = await files.fs.readFile(path).catch(() => null)
  return text === null ? '' : `${String(Buffer.byteLength(text))}:${hexDigest(text)}`
}

/** A campaign file's size in bytes (0 when missing). */
async function sizeOf(files: CampaignFiles, dir: string, rel: string): Promise<number> {
  const path = join(dir, rel)
  if (files.stat !== undefined) return (await files.stat(path).catch(() => null))?.size ?? 0
  const text = await files.fs.readFile(path).catch(() => null)
  return text === null ? 0 : Buffer.byteLength(text)
}

/** A campaign file's text from a byte offset to its end, or null when it cannot be read. */
async function readFrom(files: CampaignFiles, dir: string, rel: string, offset: number): Promise<string | null> {
  const path = join(dir, rel)
  if (files.readFrom !== undefined) return files.readFrom(path, offset).catch(() => null)
  const text = await files.fs.readFile(path).catch(() => null)
  return text === null ? null : Buffer.from(text, 'utf8').subarray(offset).toString('utf8')
}

/** Is a process alive (signal 0: no signal is sent, only the check)? */
function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errorCode(error) === 'EPERM'
  }
}

/**
 * The holder in a writer lock's content when it is another live process; this process's own lock is
 * never a holder. A lock whose `at` is missing or further than LOCK_STALE_MS from `now` is stale (its
 * writer refreshes it every LOCK_HEARTBEAT_MS), whatever its pid: a reused pid holds nothing.
 */
export function lockHolderOf(raw: unknown, now: number = Date.now()): LockHolder | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as { pid?: unknown; session?: unknown; epoch?: unknown; at?: unknown }
  if (typeof r.pid !== 'number' || r.pid === process.pid) return null
  const at = typeof r.at === 'string' ? Date.parse(r.at) : Number.NaN
  if (!Number.isFinite(at) || Math.abs(now - at) > LOCK_STALE_MS) return null
  if (!pidAlive(r.pid)) return null
  return { pid: r.pid, session: typeof r.session === 'string' ? r.session : '', epoch: typeof r.epoch === 'string' ? r.epoch : null }
}

/**
 * Another live Cortex process on this checkout writes an open campaign into this target folder:
 * its campaign id, or null. Read at a campaign start (the campaign folders' writer locks).
 */
export async function otherWindowWriter(files: CampaignFiles, workspace: string, targetRoot: string, now: number = Date.now(), roots: readonly string[] = ['.']): Promise<string | null> {
  const root = join(workspace, '.cortex', 'aidlc', 'campaigns')
  let names: string[]
  try { names = await files.fs.readdir(root) } catch { return null }
  for (const name of names.slice(0, 200)) {
    let lock: unknown = null
    try { lock = JSON.parse(await files.fs.readFile(join(root, name, WRITER_LOCK))) } catch { continue }
    if (lockHolderOf(lock, now) === null) continue
    let record: CampaignRecord | null = null
    try { record = readCampaignRecord(JSON.parse(await files.fs.readFile(join(root, name, 'campaign.json')))) } catch { record = null }
    if (record === null || record.stage === 'cancelled' || record.stage === 'done') continue
    if (campaignsCollide({ targetRoot, roots }, record)) return record.id
  }
  return null
}

/**
 * An open campaign on disk (not cancelled, not done) that collides with a campaign into this target
 * folder, other than `exceptId`, whatever its session or lock (R2-3): its id and pair, or null. They
 * collide when their target folders overlap or the target of one holds the sources of the other
 * (R3-4: an in-place campaign beside an open C++ to Rust one would rewrite its hashed sources),
 * `campaignsCollide`; a separate target folder also collides when planned source files of the open
 * campaign lie under it.
 */
export async function openCampaignOnDisk(files: CampaignFiles, workspace: string, targetRoot: string, exceptId: string | null, roots: readonly string[] = ['.']): Promise<{ id: string; pair: { from: string; to: string } } | null> {
  const root = join(workspace, '.cortex', 'aidlc', 'campaigns')
  let names: string[]
  try { names = await files.fs.readdir(root) } catch { return null }
  for (const name of names.slice(0, 200)) {
    let record: CampaignRecord | null = null
    try { record = readCampaignRecord(JSON.parse(await files.fs.readFile(join(root, name, 'campaign.json')))) } catch { record = null }
    if (record === null || record.id === exceptId || record.stage === 'cancelled' || record.stage === 'done') continue
    if (campaignsCollide({ targetRoot, roots }, record)) return { id: record.id, pair: record.pair }
    // A separate target folder that the other campaign's planned sources live under.
    try {
      const plan = JSON.parse(await files.fs.readFile(join(root, name, 'plan.json'))) as { units?: { files?: unknown }[] } | null
      const sources = (plan?.units ?? []).flatMap(unit => (Array.isArray(unit.files) ? unit.files.filter((x): x is string => typeof x === 'string') : []))
      if (sources.some(file => pathHolds(targetRoot, file))) return { id: record.id, pair: record.pair }
    } catch { /* no plan yet */ }
  }
  return null
}

function extOf(path: string): string {
  const base = path.split('/').pop() ?? path
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toLowerCase()
}

function toOutput(out: RunResult): CommandOutput {
  const stderr = out.infrastructure === null ? out.stderr : `${out.stderr}\n${out.infrastructure}`
  // `truncated`: a verdict that reads a full listing from the output must not conclude anything from a missing line.
  return { code: out.code, stdout: out.stdout, stderr, ...out.timedOut ? { timedOut: true } : {}, ...out.truncated ? { truncated: true } : {} }
}

const tail = (s: string, n: number): string => (s.length <= n ? s : `…${s.slice(s.length - n)}`)

/** One line for a measured difference. */
function describe(mismatch: CaseMismatch | null): string {
  return mismatch === null ? 'no output to compare' : `input ${mismatch.input}, expected ${mismatch.expected}, got ${mismatch.got}`
}

// ---- prompts --------------------------------------------------------------------------------------

function unitBrief(run: CampaignRun, unit: PlanUnit): string {
  const defs = run.index?.definitions.filter(d => unit.defs.includes(d.id)) ?? []
  const lines = [
    `Campaign: ${run.record.pair.from} to ${run.record.pair.to}. Unit ${unit.name} (module ${unit.module}, ${plural(unit.lines, 'line')}).`,
    `Source files: ${unit.files.join(', ') || 'none'}.`,
    ...defs.slice(0, 40).map(d => `- ${d.qualified} at ${d.file}:${d.start}-${d.end}: ${clip(d.signature, 200)}`),
    // R3-7: a unit with no definition of its own (a re-export file, constants, top-level code) is its whole files.
    ...defs.length === 0 && unit.kind === 'body' ? ['- the whole of each source file, top-level code included'] : [],
    `Target files (yours to write only as the translator): ${run.targetsOf(unit).join(', ')}.`,
    ...run.record.design.file === null ? [] : [`Design: ${run.record.design.file}`],
    `Behaviour policy: ${run.record.policy}. Unsafe budget: ${run.record.unsafeBudget} blocks per unit.`,
    `Build and test only with campaign_build and campaign_run. Read the unit with campaign_unit (action "claim").`,
  ]
  return lines.join('\n')
}

// The folder name of a unit under `golden/` and `harness/`: one collision-free helper (roles.ts),
// shared with the test author's write scope, campaign_unit claim and the harness rule of campaign_run.
export { unitDirOf }

function capturePrompt(run: CampaignRun, unit: PlanUnit): string {
  const harness = `${run.relDir}/harness/${unitDirOf(unit.id)}`
  const targets = run.targetsOf(unit)
  return [
    unitBrief(run, unit), '',
    'Capture the observable behaviour of this unit as golden cases. You may write only these two folders:',
    // The contract lines are A07's own (`harnessPromptLines`), so the prompt, the docs and the engine say the same (R3-2).
    // Pass 5 R4-4: the worked recipe of a compiled pair is quoted, and expected values are left to the engine.
    ...harnessPromptLines(harnessLayout(run.relDir, unitDirOf(unit.id)), targets, { sourceFiles: unit.files, targetRoot: run.record.targetRoot, fills: true }),
    // R3-6: each harness runs the real files and names them.
    `The source harness must load and run the unit from its own source (${unit.files.join(', ')}) and name that file in its text; the target harness must load and run the translated unit from ${targets.join(', ')} and name that file. A harness that runs its own copy of the logic, or names neither file, is refused.`,
    'When the unit can return one, include a case whose expected value is not zero, false, null or empty: the engine runs the target harness before the unit is translated, and it must not match then.',
    // Pass 5 R4-11 a: one case is no evidence of equivalence.
    `Write at least ${MIN_GOLDEN_CASES} cases, and at least one for every branch and error path of the unit; the reviewer checks the cases against the branches.`,
    `To try the source harness, write the inputs alone to ${harness}/inputs.jsonl and run it with campaign_run (command "harness", the harness file as file, that inputs file as args). Do not edit source or target files.`,
    ...refusalLines(run.captureRefusals.get(unit.id) ?? null),
    'Report the number of cases written.',
  ].join('\n')
}

/** Pass 5 R4-5: the report.md line on the checks that each target harness runs the translated code. */
function nullCheckLine(checks: Record<string, NullCheck>): string[] {
  const all = Object.values(checks)
  if (all.length === 0) return []
  const n = (kind: NullCheck): number => all.filter(c => c === kind).length
  return [`- The target harness was shown to run the translated code (null check): ran for ${n('ran')}, could not tell for ${n('could-not-tell')}, did not run for ${n('skipped')} of ${all.length} captured units.`]
}

/** Pass 5 R4-3: the reason the last capture of the unit was refused, so the next one corrects it. */
function refusalLines(reason: string | null): string[] {
  return reason === null ? [] : [`The last capture was refused: ${noEndPeriod(reason)}. Correct the files already there (do not start again from nothing), then report.`]
}

/**
 * Pass 5 R4-7: literals of earlier failing inputs and their expected values that the translated
 * target holds and the source does not (a value returned as a stored constant, a branch on a test
 * input). Values shorter than four characters are too common to tell.
 */
export function literalHits(targetText: string, sourceText: string, seen: readonly { input: string; expected: string }[]): string[] {
  const bare = (value: string): string => {
    const v = value.trim()
    return v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v
  }
  const hits: string[] = []
  for (const m of seen) {
    const expected = bare(m.expected)
    if (expected.length >= 4 && !sourceText.includes(expected) && targetText.includes(expected)) {
      hits.push(clip(`The target holds ${expected}, the expected value for the earlier failing input ${m.input}: compute it from the input, never return a stored value for a test input.`, 300))
    }
    const input = bare(m.input)
    if (input.length >= 4 && !sourceText.includes(input) && targetText.includes(input)) {
      hits.push(clip(`The target names the earlier failing input ${input}: no branch may single out a test input.`, 300))
    }
  }
  return [...new Set(hits)].slice(0, 5)
}

/**
 * N5: the rules the static check fails a unit on, as prompt lines for the translator and the
 * reviewer: every grep rule of the adapter's mapping table and the adapter's own sentence on what
 * counts as an unsafe block and how one is justified. A model that is not told them spends one of
 * the unit's equivalence attempts on each hit.
 */
export function checkedRuleLines(adapter: Pick<PairAdapter, 'mappingDefaults' | 'unsafeRule'>, unsafeBudget: number): string[] {
  return [
    'Rules the engine checks in your target files; a new hit fails the unit:',
    ...adapter.mappingDefaults.filter(rule => rule.check.kind === 'grep' && rule.check.pattern !== null).map(rule => `- ${rule.source}: use ${rule.target}. Checked: ${rule.check.description}`),
    `- At most ${plural(unsafeBudget, 'unsafe block')} per unit. ${adapter.unsafeRule}`,
  ]
}

export function translatePrompt(run: CampaignRun, unit: PlanUnit, context: { attempt: number; round: number; escalated: boolean; diagnostics: Diagnostic[]; mismatch: { mismatch: { input: string; expected: string; got: string } | null } | null; findings: string[] }, diagnosis: string | null): string {
  const parts = [unitBrief(run, unit), '', unit.kind === 'skeleton'
    ? 'Fill in the module skeleton: types and the frozen function signatures, bodies left as stubs that fail when called.'
    : 'Translate this unit into the target files. Keep the frozen signatures and the behaviour.',
  '', ...checkedRuleLines(run.adapter, run.record.unsafeBudget)]
  if (context.diagnostics.length > 0) parts.push('', `Repair round ${context.round}: the build reported`, ...context.diagnostics.filter(d => d.level === 'error').slice(0, 20).map(d => `- ${d.file ?? '?'}:${d.line ?? '?'} ${clip(d.message, 300)}`))
  if (context.mismatch?.mismatch) {
    const m = context.mismatch.mismatch
    // R3-11: one of the engine's own checks (the carried tests, the target files) is no case input.
    const said = m.input === STATIC_CHECKS_INPUT ? noEndPeriod(m.got) : CHECK_INPUTS.has(m.input) ? `${m.input}: expected ${m.expected}, got ${noEndPeriod(m.got)}` : `input ${m.input}, expected ${m.expected}, got ${m.got}`
    parts.push('', `The last attempt was not equivalent: ${said}.`)
    // Pass 5 R4-7: fix the logic, never the case.
    if (!CHECK_INPUTS.has(m.input)) parts.push('Fix the translated logic so it computes this for every input. Do not special-case this input or return its expected value as a constant: the engine searches the target for such values and refuses it.')
  }
  if (diagnosis !== null && context.mismatch?.mismatch) parts.push(`The verifier's reading of it: ${diagnosis}`)
  if (context.findings.length > 0) parts.push('', 'The review asked for:', ...context.findings.slice(0, 10).map(f => `- ${f}`))
  if (context.escalated) parts.push('', 'The repair rounds ran out once; take a fresh approach.')
  parts.push('', 'Report the target files you wrote.')
  return parts.join('\n')
}

function diagnosePrompt(run: CampaignRun, unit: PlanUnit, mismatch: CaseMismatch): string {
  const harness = `${run.relDir}/harness/${unitDirOf(unit.id)}`
  return [
    unitBrief(run, unit), '',
    `The engine ran ${harness}/target.* on the golden cases and the translated unit differs from the source: input ${mismatch.input}, expected ${mismatch.expected}, got ${mismatch.got}.`,
    'Read the source, the translated target and the harness, and explain the cause and what the translator should change. Change no file; the comparison is already measured.',
  ].join('\n')
}

/**
 * The defects of a reviewer's answer: strings only, entries that report a passed check dropped
 * (they end in "No finding." or are nothing but "none", "ok", "passed"), clipped, at most 20.
 */
export function realFindings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const passed = /(?:^|[\s:;,.(-])no (?:findings?|issues?|defects?|problems?)(?: found)?[\s.)!]*$|[:-]\s*none[\s.)!]*$|^(?:none|ok|pass(?:ed)?|n\/a)[\s.!]*$/iu
  return raw.filter((f): f is string => typeof f === 'string').map(f => f.trim()).filter(f => f !== '' && !passed.test(f)).map(f => clip(f, 400)).slice(0, 20)
}

export function reviewPrompt(run: CampaignRun, unit: PlanUnit, seen: readonly { input: string; expected: string }[] = []): string {
  const folder = `${run.relDir}/harness/${unitDirOf(unit.id)}`
  // R3-6: the reviewer reads both entries: the expected values are only as good as the source harness.
  const harness = run.adapter.harness === 'test-suite' || run.noSourceToolchain() ? ''
    : ` Also read ${folder}/source.* and ${folder}/target.*: the source harness must load and run the unit from ${unit.files.join(', ')} (not its own copy of the logic) and the target harness must run the translated unit from ${run.targetsOf(unit).join(', ')}, never the source; report it as a finding when either does not.`
      // Pass 5 R4-11 a: the golden cases are judged against the unit's branches.
      + ` Read ${run.relDir}/golden/${unitDirOf(unit.id)}/${CASES_FILE} too: report as a finding a branch or error path of the source unit that no case reaches, or fewer than ${MIN_GOLDEN_CASES} cases.`
  // Pass 5 R4-7: the reviewer looks for code that singles out the inputs that failed before.
  const special = seen.length === 0 ? ''
    : ` Earlier attempts failed on these inputs: ${clip(seen.map(m => m.input).join('; '), 300)}. Report as a finding any branch, table or constant that singles out one of them instead of computing the result.`
  return `${unitBrief(run, unit)}\n\n${checkedRuleLines(run.adapter, run.record.unsafeBudget).join('\n')}\n\nReview the translated unit: the mapping rules of the design, unsafe blocks and their justification comments, idioms of the target language.${harness}${special} Change no file. Report ok and your findings. A finding is a defect the translator must correct: list defects only, the most important first, and never list a check that passed (no entry such as "No finding."). With no defect, answer ok true and an empty findings list.`
}
