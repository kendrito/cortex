/**
 * The core's GET routes (MASTER-PLAN A.4, A.5 items 3a and 6, A.8, D.2 "Body fetch"). Same origin,
 * session-scoped, answered from memory where possible; every path a route reads is confined to the
 * workspace's AIDLC and docs folders (no `..`, no absolute paths, and its real path, links
 * resolved, must stay inside the real workspace root and an allowed folder).
 *
 *   /api/aidlc/snapshot?session&since[&epoch]   SnapshotResponse (patches, full, or empty)
 *   /api/aidlc/state?session                    on/off, kit, workspace and the host counters; without
 *                                               `session`: the host facts (enabled, epoch, openAtStart)
 *   /api/aidlc/setup?session&preview=1[&profile&mode]  SetupPlan of `init` (or `upgrade` when installed); writes nothing
 *   /api/aidlc/kit                              the Plugins card's kit check
 *   /api/aidlc/task?session&id                  TaskDetail (every finding of the task)
 *   /api/aidlc/doc?session&path                 a lifecycle or docs file as plain text
 *   /api/aidlc/requirement?session&id           RequirementDetail
 *   /api/aidlc/config?session                   RepoConfig: the repo's own AIDLC settings (A.8b); writes nothing
 *   /api/aidlc/config?session&preview=<mode>[&profile]  SetupPlan of a mode change (the kit's dry run only); writes nothing
 * The action routes (POST) are the loop's and the campaign's (registries).
 */

import type { AidlcBody, Finding, GateKey, RequirementDetail, SetupPlan, TaskDetail, TaskStatus } from '../contract/index.js'
import { CAPS, GATE_KEYS, NO_SESSION_CODE, READ_ROUTE_NAMES } from '../contract/index.js'
import { clip, contractFinding, insidePath, normalizeText, ownsFinding, plain, sections } from '../snapshot/index.js'
import type { GateCheck, WorkspaceFiles, WorkspaceFs } from '../snapshot/index.js'
import { isAbsolute, relative, resolve } from 'node:path'
import type { LoadResult, ModePreviewResult } from './config.js'
import type { RouteRequest } from './internal.js'
import { newestCheckAt } from './scheduler.js'

/** The core's GET routes, by the names of the contract (`campaign/unit` is the campaign package's). */
const R = READ_ROUTE_NAMES
export const READ_ROUTES = [R.snapshot, R.state, R.setup, R.kit, R.task, R.doc, R.requirement, R.config] as const
export const DOC_MAX_BYTES = 1_048_576

export interface ReadRoutesHost {
  json(status: number, body: unknown): Response
  /** The snapshot answer for a live session (builds the first body when needed). */
  snapshot(request: RouteRequest, since: number, epoch: string | null): Promise<unknown>
  state(request: RouteRequest): Promise<unknown>
  /** Facts that need no session (enabled, epoch, the opening at start); also sent with a 404 of the state route. */
  facts?(): Record<string, unknown>
  setupPreview(request: RouteRequest): Promise<{ ok: true; plan: SetupPlan } | { ok: false; status: number; code: string; message: string }>
  kitCheck(): Promise<unknown>
  /** The per-repo settings of the session's workspace (the file, the kit's status, the preset). */
  repoConfig(request: RouteRequest): Promise<LoadResult>
  /** The preview of a mode change for the session's workspace (the kit's dry run only; `profile` null: the repo's own). */
  modePreview?(request: RouteRequest, mode: string, profile: string | null): Promise<ModePreviewResult>
  /** The real path of an existing path (links resolved), or null when it does not exist. */
  realpath(path: string): Promise<string | null>
  /** What the lazy routes read: the body, the parsed files, the kit's checks and the workspace face. */
  lazy(request: RouteRequest): Promise<{ root: string; body: AidlcBody; files: WorkspaceFiles | null; checks: Partial<Record<GateKey, GateCheck>>; fs: WorkspaceFs } | null>
}

const NO_SESSION = { ok: false, code: NO_SESSION_CODE, message: 'No live session with that id.' } as const
const noSession = (host: ReadRoutesHost): Response => host.json(404, NO_SESSION)

/** A request path that stays inside the AIDLC folder, the configured requirements and design folders, or docs/. */
export function confinedPath(raw: string | null, files: WorkspaceFiles | null): string | null {
  if (raw === null || raw.length === 0 || raw.length > CAPS.path || raw.includes('\0')) return null
  const rel = insidePath(raw)
  if (rel === null || rel === '') return null
  const paths = files?.config?.paths
  const allowed = [files?.aidlcRoot ?? 'aidlc', 'docs', paths?.requirements, paths?.designHld, paths?.designLld, paths?.adrs]
    .filter((folder): folder is string => typeof folder === 'string' && folder.length > 0)
    .map(folder => folder.replace(/\\/gu, '/').replace(/\/+$/u, ''))
  return allowed.some(folder => rel === folder || rel.startsWith(`${folder}/`)) ? rel : null
}

/**
 * Where a confined path really leads. The workspace fs refuses a link only at the last component,
 * so a linked `docs` or `aidlc/<dir>` folder could lead elsewhere: the real file must lie inside
 * the real workspace root and, relative to it, inside an allowed folder ('outside' otherwise).
 */
export async function realInside(host: Pick<ReadRoutesHost, 'realpath'>, root: string, rel: string, files: WorkspaceFiles | null): Promise<'ok' | 'outside' | 'missing'> {
  const realRoot = await host.realpath(resolve(root))
  const realFile = await host.realpath(resolve(root, rel))
  if (realRoot === null || realFile === null) return 'missing'
  const inner = relative(realRoot, realFile)
  if (inner === '' || isAbsolute(inner)) return 'outside'
  const slashed = inner.replace(/\\/gu, '/')
  if (slashed === '..' || slashed.startsWith('../')) return 'outside'
  return confinedPath(slashed, files) === null ? 'outside' : 'ok'
}

const headingIs = (heading: string, ...names: string[]): boolean => names.some(name => heading.trim().toLowerCase().startsWith(name))

/** Acceptance criteria items and the overview of a task file. */
export function taskTextParts(raw: string): { acceptance: { text: string; done: boolean }[]; overview: string | null } {
  const text = normalizeText(raw)
  const acceptance: { text: string; done: boolean }[] = []
  let overview: string | null = null
  for (const section of sections(text, [2])) {
    if (headingIs(section.heading, 'acceptance')) {
      for (const line of section.body.split('\n')) {
        const match = /^\s*[-*]\s*\[([ xX])\]\s*(.+)$/u.exec(line)
        if (match !== null && acceptance.length < 200) acceptance.push({ text: clip(plain(match[2]!), CAPS.finding), done: match[1] !== ' ' })
      }
    } else if (overview === null && headingIs(section.heading, 'description', 'overview', 'summary', 'objective', 'goal')) {
      const body = section.body.replace(/<!--[\s\S]*?-->/gu, '').trim()
      overview = body.length === 0 ? null : clip(body, 20_000)
    }
  }
  return { acceptance, overview }
}

/** Every finding of one task, over the kit's newest gate checks. */
export function taskFindings(task: { id: number; file: string; status: TaskStatus; requirements: string[] }, checks: Partial<Record<GateKey, GateCheck>>): (Finding & { gate: GateKey })[] {
  const out: (Finding & { gate: GateKey })[] = []
  for (const gate of GATE_KEYS) {
    const check = checks[gate]
    if (check === undefined) continue
    for (const finding of check.findings) {
      if (out.length >= 500) return out
      if (ownsFinding({ id: task.id, file: task.file, status: task.status, requirements: task.requirements }, finding, gate)) out.push({ ...contractFinding(finding), gate })
    }
  }
  return out
}

/** The route handlers, by route name. */
export function readRoutes(host: ReadRoutesHost): Record<(typeof READ_ROUTES)[number], (request: RouteRequest) => Promise<Response>> {
  return {
    async snapshot(request) {
      if (request.agent === undefined) return noSession(host)
      const raw = request.url.searchParams.get('since')
      const since = raw === null || raw.trim() === '' ? -1 : Number(raw)
      const answer = await host.snapshot(request, Number.isSafeInteger(since) ? since : -1, request.url.searchParams.get('epoch'))
      return host.json(200, answer)
    },
    async state(request) {
      if (request.agent === undefined) {
        // No session named: the host facts, so a reader can see `openAtStart` before any session is open.
        const facts = host.facts?.() ?? {}
        if (request.url.searchParams.get('session') === null) return host.json(200, { ok: true, session: null, ...facts })
        return host.json(404, { ...NO_SESSION, ...facts })
      }
      return host.json(200, { ok: true, ...(await host.state(request) as object) })
    },
    async setup(request) {
      if (request.agent === undefined) return noSession(host)
      if (request.url.searchParams.get('preview') !== '1') {
        return host.json(400, { ok: false, code: 'preview-only', message: 'GET /api/aidlc/setup answers only with ?preview=1; it never writes.' })
      }
      const result = await host.setupPreview(request)
      return result.ok ? host.json(200, result.plan) : host.json(result.status, { ok: false, code: result.code, message: result.message })
    },
    async kit() {
      return host.json(200, await host.kitCheck())
    },
    async config(request) {
      if (request.agent === undefined) return noSession(host)
      const mode = request.url.searchParams.get('preview')
      if (mode !== null) {
        // The preview of a mode change, asked before the confirm step of a save (A.8b); never writes.
        if (host.modePreview === undefined) return host.json(501, { ok: false, code: 'no-preview', message: 'This host cannot preview a mode change.' })
        const preview = await host.modePreview(request, mode, request.url.searchParams.get('profile'))
        return preview.ok ? host.json(200, preview.plan) : host.json(preview.status, { ok: false, code: preview.code, message: preview.message })
      }
      const result = await host.repoConfig(request)
      return result.ok ? host.json(200, result.config) : host.json(result.status, { ok: false, code: result.code, message: result.message })
    },
    async task(request) {
      if (request.agent === undefined) return noSession(host)
      const id = Number(request.url.searchParams.get('id'))
      if (!Number.isSafeInteger(id) || id < 1) return host.json(400, { ok: false, code: 'bad-id', message: 'A task id is a positive integer.' })
      const ctx = await host.lazy(request)
      if (ctx === null) return host.json(409, { ok: false, code: 'no-body', message: 'The AIDLC body is not built yet.' })
      const task = ctx.body.tasks?.find(entry => entry.id === id) ?? null
      const entry = ctx.files?.tasks?.find(item => item.task.id === id) ?? null
      let parts: ReturnType<typeof taskTextParts> = { acceptance: [], overview: null }
      if (entry !== null && await realInside(host, ctx.root, entry.path, ctx.files) === 'ok') {
        const raw = await ctx.fs.readText(`${ctx.root.replace(/\\/gu, '/').replace(/\/+$/u, '')}/${entry.path}`)
        if (raw !== null && raw.length <= DOC_MAX_BYTES) parts = taskTextParts(raw)
      }
      const subject = task ?? (entry === null ? null : { id, file: entry.path, status: entry.task.status.status, requirements: entry.task.requirements })
      const detail: TaskDetail = {
        v: 1, id, task,
        findings: subject === null ? [] : taskFindings(subject, ctx.checks),
        acceptance: parts.acceptance, overview: parts.overview, as_of: newestCheckAt(ctx.checks),
      }
      return host.json(200, detail)
    },
    async doc(request) {
      if (request.agent === undefined) return noSession(host)
      const ctx = await host.lazy(request)
      if (ctx === null) return host.json(409, { ok: false, code: 'no-body', message: 'The AIDLC body is not built yet.' })
      const rel = confinedPath(request.url.searchParams.get('path'), ctx.files)
      if (rel === null) return host.json(403, { ok: false, code: 'path', message: 'Only files in the AIDLC and docs folders of this workspace can be read.' })
      const real = await realInside(host, ctx.root, rel, ctx.files)
      if (real === 'outside') return host.json(403, { ok: false, code: 'path', message: 'Only files in the AIDLC and docs folders of this workspace can be read.' })
      if (real === 'missing') return host.json(404, { ok: false, code: 'missing', message: `${rel} does not exist.` })
      const abs = `${ctx.root.replace(/\\/gu, '/').replace(/\/+$/u, '')}/${rel}`
      const stat = await ctx.fs.stat(abs)
      if (stat === null) return host.json(404, { ok: false, code: 'missing', message: `${rel} does not exist.` })
      if (stat.size > DOC_MAX_BYTES) return host.json(413, { ok: false, code: 'too-large', message: `${rel} is larger than 1 MiB.` })
      const text = await ctx.fs.readText(abs)
      if (text === null) return host.json(404, { ok: false, code: 'missing', message: `${rel} cannot be read.` })
      return new Response(text, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
    },
    async requirement(request) {
      if (request.agent === undefined) return noSession(host)
      const id = (request.url.searchParams.get('id') ?? '').trim()
      if (id === '' || id.length > 40 || !/^[A-Za-z0-9._:-]+$/u.test(id)) return host.json(400, { ok: false, code: 'bad-id', message: 'Not a requirement id.' })
      const ctx = await host.lazy(request)
      if (ctx === null) return host.json(409, { ok: false, code: 'no-body', message: 'The AIDLC body is not built yet.' })
      const requirement = ctx.body.requirements?.find(req => req.id === id) ?? null
      let text = ''
      const rel = requirement === null ? null : confinedPath(requirement.file, ctx.files)
      if (rel !== null && await realInside(host, ctx.root, rel, ctx.files) === 'ok') {
        const raw = await ctx.fs.readText(`${ctx.root.replace(/\\/gu, '/').replace(/\/+$/u, '')}/${rel}`)
        if (raw !== null && raw.length <= DOC_MAX_BYTES) {
          const hit = sections(normalizeText(raw), [1, 2, 3, 4, 5, 6]).find(section => section.heading.trim().startsWith(id))
          text = hit === undefined ? '' : clip(`${hit.heading.trim()}\n${hit.body.trim()}`, 50_000)
        }
      }
      // Cortex has no map from a requirement to individual tests; coverage is the requirement's own status.
      const detail: RequirementDetail = { v: 1, id, requirement, text, tests: [], as_of: newestCheckAt(ctx.checks) }
      return host.json(200, detail)
    },
  }
}
