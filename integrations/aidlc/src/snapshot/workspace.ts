/**
 * Tier 1 reader: walks one workspace's lifecycle files and parses them, re-parsing only files
 * whose modification time or size changed since the last read (MASTER-PLAN D.2 "incremental").
 * Everything is read through a small file-system face, so tests run on an in-memory tree and the
 * host on `node:fs`. Reads stay inside the workspace: a configured path that is absolute or
 * climbs out with `..` is refused and reported, never followed. A read never throws for a bad
 * file; what could not be read is reported in `problems` and `unavailable`.
 */

import type { Reason, UnavailableBlock } from '../contract/index.js'
import { DEFAULT_PATHS, reqIdRegex, resolveConfig } from './config.js'
import type { ResolvedConfig } from './config.js'
import {
  HANDOFF_FILE, PLAN_FILE, REVIEW_FILE, TASK_FILE, parseHandoff, parsePlan, parseRequirements, parseReview, parseTask, parseTracker,
  parseWaivedReqs,
} from './parse.js'
import type { ParsedHandoff, ParsedPlan, ParsedRequirement, ParsedReview, ParsedTask, ParsedTracker } from './parse.js'
import { clip, slashPath } from './text.js'

export interface FileStat { mtimeMs: number; size: number }
export interface DirEntry { name: string; dir: boolean }

/** The file-system face the reader uses. Paths are absolute, joined with `/`. */
export interface WorkspaceFs {
  /** Entries of a directory, or null when it does not exist or cannot be listed. */
  readDir(path: string): Promise<DirEntry[] | null>
  /** Size and modification time of a file, or null when it does not exist. */
  stat(path: string): Promise<FileStat | null>
  /** The file as UTF-8 text, or null when it cannot be read. */
  readText(path: string): Promise<string | null>
  /**
   * Modification time of a directory (it moves when an entry is added, removed or renamed), or
   * null when it is not a directory. Optional: without it a file copied into a requirements folder
   * with its old time kept is only caught by the kit-count guard (see `CoverageInputs`).
   */
  dirMtime?(path: string): Promise<number | null>
}

/** Reader limits: files larger than this are not parsed; the requirements walk stops at these. */
export const READ_LIMITS = { fileBytes: 1_048_576, requirementFiles: 2_000, requirementDepth: 8, taskFiles: 5_000 } as const

/** The workspace-relative path of the kit's config (its install marker). */
export const CONFIG_PATH = 'aidlc/aidlc.config.toml'

/** A task file; `mtimeMs` is the file's modification time (the snapshot lists a `tasks/done` file closed in this run). */
export interface TaskEntry { path: string; name: string; inDone: boolean; mtimeMs: number; task: ParsedTask }
export interface PlanEntry { path: string; name: string; inDone: boolean; mtimeMs: number; plan: ParsedPlan }
export interface RequirementEntry extends ParsedRequirement { file: string }
export interface ReviewEntry extends ParsedReview { path: string; task: number; gate: string }
export interface HandoffEntry extends ParsedHandoff { path: string }

/**
 * What requirement coverage needs to know about the files the last validation check judged: the
 * newest modification time (ms) among the config, the requirement files and folders read, and
 * the RTM waivers file (0 when none was found), and whether the waivers file exists now. A time
 * later than the check means the check is older than the files, so the kit's silence about a
 * requirement no longer says anything (MASTER-PLAN A.4 coverage, FINAL-DESIGN "Coverage turns
 * green only for a tagged test that ran and passed").
 */
export interface CoverageInputs { newestMs: number; waiversFile: boolean }

export interface WorkspaceFiles {
  root: string
  /** True when `aidlc/aidlc.config.toml` exists (the kit's install marker for a workspace). */
  installed: boolean
  config: ResolvedConfig | null
  /** Workspace-relative AIDLC folder (`aidlc` unless the config says otherwise); null when refused. */
  aidlcRoot: string | null
  tasks: TaskEntry[] | null
  plans: PlanEntry[]
  tracker: ParsedTracker | null
  requirements: RequirementEntry[] | null
  /**
   * Requirement ids the RTM waivers file (`paths.rtm_waivers`) accepts as orphans: empty when the
   * file does not exist, null when it could not be read or its path points outside the workspace.
   */
  waivedReqs: ReadonlySet<string> | null
  coverageInputs: CoverageInputs
  reviews: Map<string, ReviewEntry>            // key `${task}:${gate}`
  handoffs: Map<number, HandoffEntry>
  problems: Reason[]
  unavailable: Partial<Record<UnavailableBlock, Reason>>
  /** Files parsed (not served from the cache) by this read; for tests and the benchmark. */
  parsed: number
}

/** A workspace-relative path that stays inside the workspace, normalized; null otherwise. */
export function insidePath(path: string): string | null {
  const slashed = slashPath(path.trim()).replace(/^\.\//u, '')
  if (slashed.length === 0) return ''
  if (/^[A-Za-z]:/u.test(slashed) || slashed.startsWith('/') || slashed.startsWith('~')) return null
  const parts = slashed.split('/').filter(part => part.length > 0 && part !== '.')
  if (parts.some(part => part === '..')) return null
  return parts.join('/')
}

interface CacheEntry { mtimeMs: number; size: number; value: unknown }

/** One file read: missing, unreadable (with why and, when known, its stat), or parsed (with its stat). */
type Read<T> = { kind: 'missing' } | { kind: 'problem'; message: string; stat?: FileStat } | { kind: 'ok'; value: T; stat: FileStat }

const statOf = (read: Read<unknown>): FileStat | undefined => (read.kind === 'missing' ? undefined : read.stat)
type Note = (code: string, message: string) => void

const byName = (a: DirEntry, b: DirEntry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

export class WorkspaceReader {
  readonly root: string
  private readonly fs: WorkspaceFs
  /**
   * Parsed files keyed by parse key and path (`${key}\u0000${path}`): one file read two ways in
   * the same pass (a waivers file inside the requirements folder is both a requirements file and
   * the waivers file) keeps both parses instead of evicting one another on every read.
   */
  private cache = new Map<string, CacheEntry>()
  /** Cache keys used by the current read; the others are dropped when it finishes. */
  private seen = new Set<string>()
  private parsedCount = 0

  constructor(root: string, fs: WorkspaceFs) {
    this.root = slashPath(root)
    this.fs = fs
  }

  private abs(rel: string): string {
    return rel.length === 0 ? this.root : `${this.root}/${rel}`
  }

  /** A parsed file, from the cache when its stat is unchanged since the same parse of it. */
  private async file<T>(rel: string, key: string, parse: (text: string) => T): Promise<Read<T>> {
    const path = this.abs(rel)
    const stat = await this.fs.stat(path)
    if (stat === null) return { kind: 'missing' }
    const cacheKey = `${key}\u0000${path}`
    this.seen.add(cacheKey)
    const hit = this.cache.get(cacheKey)
    if (hit !== undefined && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      return { kind: 'ok', value: hit.value as T, stat }
    }
    if (stat.size > READ_LIMITS.fileBytes) return { kind: 'problem', message: `${rel} is larger than 1 MiB and was not read`, stat }
    const text = await this.fs.readText(path)
    if (text === null) return { kind: 'problem', message: `${rel} could not be read`, stat }
    let value: T
    try {
      value = parse(text)
    } catch {
      // A parser that throws (a bug, or a stack overflow on a pathological file) must not stop the
      // whole build: the file is reported and not cached, so the next read tries it again.
      this.cache.delete(cacheKey)
      return { kind: 'problem', message: `${rel} could not be parsed`, stat }
    }
    this.parsedCount++
    this.cache.set(cacheKey, { mtimeMs: stat.mtimeMs, size: stat.size, value })
    return { kind: 'ok', value, stat }
  }

  private list(rel: string): Promise<DirEntry[] | null> {
    return this.fs.readDir(this.abs(rel))
  }

  /** Read the workspace. */
  async read(): Promise<WorkspaceFiles> {
    this.seen = new Set()
    this.parsedCount = 0
    const problems: Reason[] = []
    const unavailable: Partial<Record<UnavailableBlock, Reason>> = {}
    const note: Note = (code, message) => { problems.push({ code, message: clip(message, 400) }) }

    const configRead = await this.file(CONFIG_PATH, 'config', resolveConfig)
    const files: WorkspaceFiles = {
      root: this.root, installed: configRead.kind !== 'missing', config: null, aidlcRoot: null, tasks: null, plans: [], tracker: null,
      requirements: null, waivedReqs: null, coverageInputs: { newestMs: statOf(configRead)?.mtimeMs ?? 0, waiversFile: false },
      reviews: new Map(), handoffs: new Map(), problems, unavailable, parsed: 0,
    }
    if (configRead.kind === 'missing') {
      const reason = { code: 'not-installed', message: 'AIDLC is not set up in this workspace.' }
      for (const block of ['config', 'plan', 'requirements', 'tasks'] as const) unavailable[block] = reason
      return this.finish(files)
    }
    if (configRead.kind === 'problem') {
      unavailable.config = { code: 'unreadable', message: clip(configRead.message, 400) }
      note('config', configRead.message)
    } else {
      files.config = configRead.value
      for (const problem of configRead.value.problems.slice(0, 5)) note('config', `aidlc.config.toml: ${problem}`)
    }
    const config = files.config
    const aidlcRoot = insidePath(config?.paths.aidlcRoot ?? 'aidlc')
    files.aidlcRoot = aidlcRoot
    if (aidlcRoot === null) {
      const reason = { code: 'outside-workspace', message: 'paths.aidlc_root points outside the workspace; it was not read.' }
      unavailable.tasks = reason
      unavailable.plan = reason
      note('paths', reason.message)
    }
    const reqRegex = reqIdRegex(config ?? { reqIdFormat: 'REQ-\\d{3}', profile: 'standard' })
    const regexKey = reqRegex.source

    const none = <T>(value: T): Promise<T> => Promise.resolve(value)
    const waiversPath = insidePath(config?.paths.rtmWaivers ?? DEFAULT_PATHS.rtmWaivers)
    const [tasks, plans, tracker, reviews, handoffs, requirements, waivers] = await Promise.all([
      aidlcRoot === null ? none(null) : this.readTasks(aidlcRoot, reqRegex, regexKey, note, unavailable),
      aidlcRoot === null ? none([]) : this.readPlans(aidlcRoot, note),
      aidlcRoot === null ? none<Read<ParsedTracker>>({ kind: 'missing' }) : this.file(`${aidlcRoot}/task-tracker.md`, 'tracker', parseTracker),
      aidlcRoot === null ? none(new Map<string, ReviewEntry>()) : this.readReviews(`${aidlcRoot}/reviews`),
      aidlcRoot === null ? none(new Map<number, HandoffEntry>()) : this.readHandoffs(`${aidlcRoot}/agent-handoffs`),
      this.readRequirements(config?.paths.requirements ?? 'docs/requirements', reqRegex, regexKey, note, unavailable),
      waiversPath === null || waiversPath.length === 0 ? none<Read<ReadonlySet<string>> | null>(null) : this.file(waiversPath, 'waivers', parseWaivedReqs),
    ])
    files.tasks = tasks
    files.plans = plans
    if (tracker.kind === 'problem') note('tracker', tracker.message)
    else if (tracker.kind === 'ok') files.tracker = tracker.value
    files.reviews = reviews
    files.handoffs = handoffs
    files.requirements = requirements.entries
    files.coverageInputs = {
      newestMs: Math.max(files.coverageInputs.newestMs, requirements.newestMs, (waivers === null ? undefined : statOf(waivers))?.mtimeMs ?? 0),
      waiversFile: waivers !== null && waivers.kind !== 'missing',
    }
    // A waiver read that fails leaves `waivedReqs` null: coverage then never shows a requirement
    // with no test of its own as passing (it cannot tell a waived orphan from a covered one).
    if (waivers === null) note('paths', 'paths.rtm_waivers is not a file inside the workspace; it was not read.')
    else if (waivers.kind === 'problem') note('waivers', waivers.message)
    else files.waivedReqs = waivers.kind === 'ok' ? waivers.value : new Set<string>()
    return this.finish(files)
  }

  /** Drop cache entries (file and parse) not used by this read, and stamp the parse count. */
  private finish(files: WorkspaceFiles): WorkspaceFiles {
    for (const cacheKey of this.cache.keys()) if (!this.seen.has(cacheKey)) this.cache.delete(cacheKey)
    files.parsed = this.parsedCount
    return files
  }

  private async readTasks(
    aidlcRoot: string, regex: RegExp, regexKey: string, note: Note, unavailable: Partial<Record<UnavailableBlock, Reason>>,
  ): Promise<TaskEntry[] | null> {
    const dir = `${aidlcRoot}/tasks`
    const [active, done] = await Promise.all([this.list(dir), this.list(`${dir}/done`)])
    if (active === null) return []
    const wanted = [
      ...active.filter(entry => !entry.dir && TASK_FILE.test(entry.name)).sort(byName).map(entry => ({ name: entry.name, inDone: false })),
      ...(done ?? []).filter(entry => !entry.dir && TASK_FILE.test(entry.name)).sort(byName).map(entry => ({ name: entry.name, inDone: true })),
    ]
    if (wanted.length > READ_LIMITS.taskFiles) {
      unavailable.tasks = { code: 'too-many', message: `More than ${String(READ_LIMITS.taskFiles)} task files; the task list was not read.` }
      return null
    }
    const entries = await Promise.all(wanted.map(async ({ name, inDone }): Promise<TaskEntry | null> => {
      const path = inDone ? `${dir}/done/${name}` : `${dir}/${name}`
      const read = await this.file(path, `task:${regexKey}`, text => parseTask(text, name, regex))
      if (read.kind === 'problem') { note('task', read.message); return null }
      if (read.kind === 'missing' || read.value === null) return null
      for (const problem of read.value.problems) note('task', `${path} ${problem}`)
      return { path, name, inDone, mtimeMs: read.stat.mtimeMs, task: read.value }
    }))
    return entries.filter((entry): entry is TaskEntry => entry !== null)
  }

  private async readPlans(aidlcRoot: string, note: Note): Promise<PlanEntry[]> {
    const dir = `${aidlcRoot}/plans`
    const [active, done] = await Promise.all([this.list(dir), this.list(`${dir}/done`)])
    const wanted = [
      ...(active ?? []).filter(entry => !entry.dir && PLAN_FILE.test(entry.name)).sort(byName).map(entry => ({ name: entry.name, inDone: false })),
      ...(done ?? []).filter(entry => !entry.dir && PLAN_FILE.test(entry.name)).sort(byName).map(entry => ({ name: entry.name, inDone: true })),
    ]
    const entries = await Promise.all(wanted.map(async ({ name, inDone }): Promise<PlanEntry | null> => {
      const path = inDone ? `${dir}/done/${name}` : `${dir}/${name}`
      const read = await this.file(path, 'plan', text => parsePlan(text, name))
      if (read.kind === 'problem') { note('plan', read.message); return null }
      if (read.kind === 'missing') return null
      return { path, name, inDone, mtimeMs: read.stat.mtimeMs, plan: read.value }
    }))
    return entries.filter((entry): entry is PlanEntry => entry !== null)
  }

  private async readReviews(dir: string): Promise<Map<string, ReviewEntry>> {
    const out = new Map<string, ReviewEntry>()
    const entries = await this.list(dir)
    if (entries === null) return out
    const reads = await Promise.all([...entries].sort(byName).map(async entry => {
      const match = REVIEW_FILE.exec(entry.name)
      if (entry.dir || match === null) return null
      const path = `${dir}/${entry.name}`
      const read = await this.file(path, 'review', parseReview)
      return read.kind === 'ok' ? { ...read.value, path, task: Number(match[1]), gate: match[2]! } : null
    }))
    for (const review of reads) if (review !== null) out.set(`${String(review.task)}:${review.gate}`, review)
    return out
  }

  private async readHandoffs(dir: string): Promise<Map<number, HandoffEntry>> {
    const out = new Map<number, HandoffEntry>()
    const entries = await this.list(dir)
    if (entries === null) return out
    // YAML first, then JSON, so JSON wins for the same task (Cortex writes JSON).
    const sorted = [...entries].sort((a, b) => (a.name.endsWith('.json') ? 1 : 0) - (b.name.endsWith('.json') ? 1 : 0) || byName(a, b))
    const reads = await Promise.all(sorted.map(async entry => {
      const match = HANDOFF_FILE.exec(entry.name)
      if (entry.dir || match === null) return null
      const path = `${dir}/${entry.name}`
      const read = await this.file(path, 'handoff', text => parseHandoff(text, entry.name))
      return read.kind === 'ok' && read.value !== null ? { task: Number(match[1]), entry: { ...read.value, path } } : null
    }))
    for (const item of reads) if (item !== null) out.set(item.task, item.entry)
    return out
  }

  /**
   * The requirements under the configured folder, and the newest modification time among the
   * requirement files and the folders walked (a folder's time catches a file copied in with its
   * old time kept, a rename, and a removal).
   */
  private async readRequirements(
    configured: string, regex: RegExp, regexKey: string, note: Note, unavailable: Partial<Record<UnavailableBlock, Reason>>,
  ): Promise<{ entries: RequirementEntry[] | null; newestMs: number }> {
    const base = insidePath(configured)
    if (base === null) {
      const reason = { code: 'outside-workspace', message: 'paths.requirements points outside the workspace; it was not read.' }
      unavailable.requirements = reason
      note('paths', reason.message)
      return { entries: null, newestMs: 0 }
    }
    const files: string[] = []
    const dirTimes: Promise<number | null>[] = []
    const walk = async (rel: string, depth: number): Promise<void> => {
      if (depth > READ_LIMITS.requirementDepth || files.length >= READ_LIMITS.requirementFiles) return
      const entries = await this.list(rel)
      if (entries === null) return
      if (this.fs.dirMtime !== undefined) dirTimes.push(this.fs.dirMtime(this.abs(rel)))
      for (const entry of [...entries].sort(byName)) {
        if (files.length >= READ_LIMITS.requirementFiles) return
        if (entry.name.startsWith('.')) continue
        const child = rel.length === 0 ? entry.name : `${rel}/${entry.name}`
        if (entry.dir) await walk(child, depth + 1)
        else if (entry.name.toLowerCase().endsWith('.md')) files.push(child)
      }
    }
    await walk(base, 0)
    let newestMs = 0
    const parsed = await Promise.all(files.map(async file => {
      const read = await this.file(file, `req:${regexKey}`, text => parseRequirements(text, regex))
      newestMs = Math.max(newestMs, statOf(read)?.mtimeMs ?? 0)
      if (read.kind === 'problem') { note('requirements', read.message); return [] }
      if (read.kind === 'missing') return []
      return read.value.map((req: ParsedRequirement): RequirementEntry => ({ ...req, file }))
    }))
    for (const time of await Promise.all(dirTimes)) newestMs = Math.max(newestMs, time ?? 0)
    const out: RequirementEntry[] = []
    const seen = new Set<string>()
    for (const req of parsed.flat()) {
      if (seen.has(req.id)) continue
      seen.add(req.id)
      out.push(req)
    }
    return { entries: out, newestMs }
  }
}
