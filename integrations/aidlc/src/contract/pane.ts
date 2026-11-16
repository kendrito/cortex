/**
 * The only door between the pane and the app (MASTER-PLAN A.4 contract/pane.ts). The real source
 * (A20) and the scripted fake source (A04) implement the same face; the lazy route payloads and
 * the setup preview are defined here too.
 */

import type { AgentNode } from './agents.js'
import type { EvidenceLevel, UnitState } from './campaign.js'
import type { ConfigMode, RepoConfig, RepoConfigValues } from './config.js'
import type { AidlcSnapshot, Approval, Finding, GateKey, Iso, Requirement, Task } from './snapshot.js'

export interface PaneInput { snapshot: AidlcSnapshot | null; tree: AgentNode | null; session: { id: string; title: string; running: boolean; modelLabel: string | null }; host: { fullscreen: boolean; visible: boolean; reducedMotion: boolean } }
export interface PaneSource { get(): PaneInput; subscribe(onChange: () => void): () => void }
export interface PaneActions {
  approve(a: Approval): Promise<ActionResult>; requestChanges(a: Approval, note: string): Promise<ActionResult>
  answerInChat(): void; resumeRun(opts?: { continue?: boolean; raiseLimit?: boolean }): Promise<ActionResult>; retryKit(): Promise<ActionResult>
  stopCampaign(): Promise<ActionResult>
  /** Turns AIDLC on for the session. A promise resolves to the failure text to show, or null when AIDLC was turned on; never rejects. */
  turnOn(): void | Promise<string | null>
  /**
   * The setup preview (preview true) or the setup itself after consent. choice is the preset held on the
   * setup card (A.8b); absent = the Default for new repos.
   */
  setup(preview: boolean, choice?: RepoConfigValues): Promise<ActionResult | SetupPlan>
  /** GET /api/aidlc/config (validated); rejects with a message the settings layer shows. */
  loadConfig(): Promise<RepoConfig>
  /**
   * POST /api/aidlc/config with the nonce and file digest of config (the read the person edited) and the
   * whole `values`. A read is spent by one save: after a refusal, loadConfig again before the next save.
   */
  saveConfig(config: RepoConfig, values: RepoConfigValues): Promise<ActionResult>
  /**
   * GET /api/aidlc/config?preview=<mode>: what a change to that mode would add to the repo, before anything
   * is written (A.8b: a mode change goes through the same preview-then-consent path as an upgrade). Rejects
   * with the message to show; the settings layer then does not save. Optional: a source without it (an
   * older or scripted one) saves a mode change without the file list.
   */
  previewMode?(mode: ConfigMode): Promise<SetupPlan>
  openFile(path: string): void; openAgent(agentId: string): void
  fetchTask(id: number): Promise<TaskDetail>; fetchDoc(path: string): Promise<string>; fetchRequirement(id: string): Promise<RequirementDetail>; fetchUnit(id: string): Promise<UnitEvidence>
}
export type ActionResult = { ok: true; rev: number } | { ok: false; code: string; message: string }

/** GET /api/aidlc/task?id= : one task with every finding (the snapshot carries only the top one per gate). */
export interface TaskDetail {
  v: 1; id: number; task: Task | null                    // null: the task file is gone
  findings: (Finding & { gate: GateKey })[]
  acceptance: { text: string; done: boolean }[]
  overview: string | null                                // plain text of the task's description section
  as_of: Iso | null
}

/** GET /api/aidlc/requirement?id= : the requirement text and its covering tests. */
export interface RequirementDetail {
  v: 1; id: string; requirement: Requirement | null
  text: string
  tests: { id: string; file: string | null; status: Requirement['covered'] }[]
  as_of: Iso | null
}

/**
 * GET /api/aidlc/campaign/unit?id= : one unit's evidence record (B.5 `evidence/<unit>.json`).
 *
 * The engine writes this record from the unit's first attempt on, before every figure is known:
 * `unsafe` is measured by the unit's static check after it compiles, and `lint_warnings` only once
 * a lint run covered the unit (lint runs per module, when the whole module settles). Until then
 * both are null ("not measured yet" in the pane), never a made-up 0 or "clean".
 */
export interface UnitEvidence {
  v: 1; id: string; name: string; module: string; state: UnitState; level: EvidenceLevel
  tests: { carried: number; generated: number; passed: number; failed: number }
  golden: { matched: number; total: number }
  coverage_src: number | null; fuzz_seconds: number
  mismatches: { input: string; expected: string; got: string }[]
  compile_rounds: number
  lint_warnings: number | null                           // null: no lint run covered this unit yet
  unsafe: { blocks: number; justified: number } | null   // null: the unit's static check has not run yet
  attempts: number; model: string | null; tokens: number; duration_ms: number
  source_hash: string | null; source_files: string[]; target_files: string[]
  network: { registry: string; command: string; at: Iso }[]
  /**
   * Whether the target harness was shown to run the translated code (the null check): `ran`, it did;
   * `could-not-tell`, the check ran but proved nothing; `skipped`, it did not run. Absent: not recorded
   * (an older record, or a unit not captured yet); the unit view then draws no line.
   */
  null_check?: 'ran' | 'could-not-tell' | 'skipped'
  as_of: Iso | null
}

/** GET /api/aidlc/setup?preview=1 and the `upgrade` preview: what a setup would write, before anything is written. */
export interface SetupPlan {
  v: 1; kind: 'init' | 'upgrade'
  workspace: string; profile: string; mode: string; agent: 'generic'
  count: number                                          // files that would be created or updated
  files: { path: string; action: 'create' | 'update' | 'keep' }[]
  notes: string[]                                        // kit messages, neutralised
}
