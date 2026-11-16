/**
 * The setup preview as a `SetupPlan` (contract/pane.ts; MASTER-PLAN A.8 `/aidlc init` and
 * `upgrade` show a preview first, `GET /api/aidlc/setup?preview=1`). Two kit outputs are read:
 *   - `init --dry-run` (adoption.plan rendered): `  create    aidlc/README.md  — governance mode`,
 *     actions create, overwrite, keep, skip, remove; plus the files `init` writes beside the plan
 *     (config, tracker, roster, the generic adapter file, the prompt-log ignore lines), which the
 *     dry run does not print.
 *   - `upgrade` without `--apply`: `  ADD      aidlc/<file>`, `  REPLACE  aidlc/<file>`,
 *     `  CONFIG   add <setting> to aidlc/aidlc.config.toml`, `  IGNORE   add <line> to .gitignore`,
 *     `  note: <text>`.
 * Pure. Kit sentences that become notes pass through `neutral` (the host passes the A.6 neutraliser).
 */

import type { SetupPlan } from '../contract/index.js'
import { CAPS } from '../contract/index.js'
import { clip } from '../snapshot/text.js'
import { KIT_AGENT } from './constants.js'

type PlanFile = SetupPlan['files'][number]

export interface PreviewContext {
  workspace: string
  profile: string
  mode: string
  /** Workspace-relative existence check for the files `init` writes beside the plan. */
  exists?: (relativePath: string) => boolean
  /** Applied to every kit sentence copied into `notes`. */
  neutral?: (text: string) => string
}

const FILES_MAX = 2000
const NOTES_MAX = 50

/**
 * What `init` writes outside the printed plan (the generic adapter file and the project's own
 * scaffold). `.gitignore` is created or updated with the prompt-log lines.
 */
export const INIT_EXTRA_FILES: readonly string[] = [
  'aidlc/aidlc.config.toml',
  'aidlc/task-tracker.md',
  'aidlc/team.json',
  'AI_AGENT.md',
  '.gitignore',
]

const INIT_PINNED: ReadonlySet<string> = new Set(INIT_EXTRA_FILES)

/**
 * Dedupes, caps the listed rows at the contract's 2,000 and builds the plan. `count` stays the true
 * total of files that would be created or updated (the contract's meaning), so it can exceed the
 * listed rows; a note says how many are not listed. Rows in `pinned` (the scaffold files `init`
 * writes beside the plan) always keep their slots inside the cap, in their original order.
 */
function finish(kind: SetupPlan['kind'], context: PreviewContext, files: PlanFile[], notes: string[], pinned: ReadonlySet<string> = new Set()): SetupPlan {
  const neutral = context.neutral ?? ((text: string) => text)
  const seen = new Set<string>()
  const unique = files.filter(file => {
    if (seen.has(file.path)) return false
    seen.add(file.path)
    return true
  })
  const pinnedRows = unique.filter(file => pinned.has(file.path)).length
  let room = FILES_MAX - Math.min(pinnedRows, FILES_MAX)
  const listed = unique.length <= FILES_MAX ? unique : unique.filter(file => {
    if (pinned.has(file.path)) return true
    if (room <= 0) return false
    room -= 1
    return true
  }).slice(0, FILES_MAX)
  const kept = listed.map(file => ({ path: clip(file.path, CAPS.path), action: file.action }))
  const allNotes = notes.map(note => clip(neutral(note), CAPS.finding))
  if (unique.length > listed.length) allNotes.unshift(`${String(unique.length - listed.length)} more files are not listed.`)
  return {
    v: 1, kind, workspace: clip(context.workspace, CAPS.path), profile: clip(context.profile, CAPS.name), mode: clip(context.mode, CAPS.name),
    agent: KIT_AGENT,
    count: unique.filter(file => file.action !== 'keep').length,
    files: kept,
    notes: allNotes.slice(0, NOTES_MAX),
  }
}

const INIT_LINE = /^\s{2}(create|overwrite|keep|remove|skip)\s+(\S+)(?:\s+.*)?$/u

/** `init --dry-run` output -> SetupPlan (kind 'init'). */
export function parseInitPreview(stdout: string, context: PreviewContext): SetupPlan {
  const files: PlanFile[] = []
  const notes: string[] = []
  let removals = 0
  for (const line of stdout.split(/\r?\n/u)) {
    const match = INIT_LINE.exec(line)
    if (match !== null) {
      const [, action, path] = match as unknown as [string, string, string]
      if (action === 'create') files.push({ path, action: 'create' })
      else if (action === 'overwrite') files.push({ path, action: 'update' })
      else if (action === 'remove') removals += 1
      else files.push({ path, action: 'keep' })   // keep: identical; skip: changed here and left alone
      continue
    }
    const note = /^\s{2}note:\s+(.+)$/u.exec(line)
    if (note !== null) notes.push(note[1] as string)
    const caps = /^\s{2}capabilities detected:\s+(.+)$/u.exec(line)
    if (caps !== null) notes.push(`Capabilities found in this workspace: ${caps[1] as string}.`)
  }
  if (removals > 0) notes.push(`The kit would remove ${String(removals)} files it installed for a stronger mode.`)
  const exists = context.exists ?? (() => false)
  for (const path of INIT_EXTRA_FILES) {
    if (files.some(file => file.path === path)) continue
    files.push({ path, action: path === '.gitignore' && exists(path) ? 'update' : exists(path) ? 'keep' : 'create' })
  }
  return finish('init', context, files, notes, INIT_PINNED)
}

const UPGRADE_LINE = /^\s{2}(ADD|REPLACE)\s+(\S+)\s*$/u
const UPGRADE_CONFIG = /^\s{2}CONFIG\s+add\s+(.+?)\s+to\s+(\S+)\s*$/u
const UPGRADE_IGNORE = /^\s{2}IGNORE\s+add\s+(.+?)\s+to\s+(\S+)\s*$/u

/** `upgrade` (preview) output -> SetupPlan (kind 'upgrade'). The mode comes from the kit's first line when it names one. */
export function parseUpgradePreview(stdout: string, context: PreviewContext): SetupPlan {
  const files: PlanFile[] = []
  const notes: string[] = []
  let mode = context.mode
  for (const line of stdout.split(/\r?\n/u)) {
    const head = /^aidlc upgrade: source kit_version=(\S+?)(?:, installed mode=(\S+))?\s*$/u.exec(line)
    if (head !== null) {
      if (head[2] !== undefined) mode = head[2]
      notes.push(`Kit version ${head[1] as string}.`)
      continue
    }
    const change = UPGRADE_LINE.exec(line)
    if (change !== null) {
      files.push({ path: change[2] as string, action: change[1] === 'ADD' ? 'create' : 'update' })
      continue
    }
    const config = UPGRADE_CONFIG.exec(line)
    if (config !== null) {
      files.push({ path: config[2] as string, action: 'update' })
      notes.push(`Adds the setting ${config[1] as string} to ${config[2] as string}.`)
      continue
    }
    const ignore = UPGRADE_IGNORE.exec(line)
    if (ignore !== null) {
      files.push({ path: ignore[2] as string, action: 'update' })
      notes.push(`Adds ${ignore[1] as string} to ${ignore[2] as string}.`)
      continue
    }
    const note = /^\s{2}note:\s+(.+)$/u.exec(line)
    if (note !== null) notes.push(note[1] as string)
  }
  if (files.length === 0) notes.push('The lifecycle files already match the bundled kit.')
  return finish('upgrade', { ...context, mode }, files, notes)
}
