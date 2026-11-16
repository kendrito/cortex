/**
 * The write-scope enforcement engine (MASTER-PLAN A.3, B.4, E.5: A12 owns the engine, the general
 * roles' table is A12's, the campaign roles' table is A13's). It runs in the host's
 * `tools/pre-execute` pipeline through one registered write-scope provider: for a write call of a
 * tagged agent it asks every provider for the role's scope (`registries.scopesFor`, the first
 * provider that knows the role answers) and denies the whole call when any written path is outside
 * it. Untagged agents and roles no provider knows have no rule here (the kit's guards and the
 * sandbox still apply).
 *
 * Paths: every written path is made workspace-relative against the first base that holds it: the
 * caller's project root (a worktree that carries the lifecycle files is its own root), the
 * governing session's root, or a git worktree of the governing repository (a folder whose `.git`
 * file points into `<root>/.git/worktrees/`). A link inside the workspace that leads out of it is
 * judged by where it leads (the nearest existing ancestor is resolved). A path no base holds is a
 * write outside the workspace and is refused. Case is ignored on Windows.
 *
 * Globs: `**` any number of segments, `*` and `?` within a segment, `{a,b}` alternatives, a glob
 * with no wildcard is an exact path, `dir/**` also matches `dir` itself. A `!` glob excludes; a
 * path is allowed when a positive glob matches it and no exclusion does.
 */

import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type { GuardVerdict, WriteCall, WriteScopeProvider } from '../internal.js'
import type { Registries } from '../registries.js'
import { generalRole, generalScopes, writesText } from './roles.js'
import type { ScopePaths } from './roles.js'

// ---- globs -----------------------------------------------------------------------------------

const compiled = new Map<string, RegExp>()

function globSource(glob: string): string {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const before = i === 0 || glob[i - 1] === '/'
        const after = glob[i + 2] === undefined || glob[i + 2] === '/'
        if (before && after) {
          // `**/` any leading segments (none included); a final `**` everything below.
          if (glob[i + 2] === '/') { out += '(?:[^/]*/)*'; i += 2 } else { out += '.*'; i += 1 }
          continue
        }
        out += '[^/]*'
        i += 1
        continue
      }
      out += '[^/]*'
    } else if (c === '?') {
      out += '[^/]'
    } else if (c === '{') {
      const end = glob.indexOf('}', i)
      if (end < 0) { out += '\\{'; continue }
      out += `(?:${glob.slice(i + 1, end).split(',').map(part => globSource(part)).join('|')})`
      i = end
    } else {
      out += c.replace(/[.+^$()|[\]\\]/gu, '\\$&')
    }
  }
  return out
}

/** Does a workspace-relative path match a glob? `dir/**` matches `dir` too. */
export function globMatch(glob: string, path: string, caseless = process.platform === 'win32'): boolean {
  const g = glob.replace(/\\/gu, '/').replace(/^\.\//u, '')
  const p = path.replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
  const key = `${caseless ? 'i' : 's'}:${g}`
  let regex = compiled.get(key)
  if (regex === undefined) {
    const body = g.endsWith('/**') ? `${globSource(g.slice(0, -3))}(?:/.*)?` : globSource(g)
    regex = new RegExp(`^${body}$`, caseless ? 'iu' : 'u')
    if (compiled.size > 2_000) compiled.clear()
    compiled.set(key, regex)
  }
  return regex.test(p)
}

/** Allowed: some positive glob matches and no `!` glob does. */
export function inScope(scopes: readonly string[], path: string, caseless = process.platform === 'win32'): boolean {
  let allowed = false
  for (const glob of scopes) {
    if (glob.startsWith('!')) {
      if (globMatch(glob.slice(1), path, caseless)) return false
    } else if (!allowed && globMatch(glob, path, caseless)) {
      allowed = true
    }
  }
  return allowed
}

// ---- paths -----------------------------------------------------------------------------------

/** What the engine reads from the disk (injected; the suites use a memory fake). */
export interface ScopeFs {
  /** The real path of an existing path (links resolved), or null when it does not exist. */
  realpath(path: string): Promise<string | null>
  /** A small text file, or null. */
  readText(path: string): Promise<string | null>
}

const norm = (path: string): string => resolve(path).replace(/\\/gu, '/').replace(/\/+$/u, '')

/** `path` relative to `base` (forward slashes), or null when it is not inside it. */
export function within(base: string, path: string, caseless = process.platform === 'win32'): string | null {
  const b = norm(base)
  const p = norm(path)
  const bb = caseless ? b.toLowerCase() : b
  const pp = caseless ? p.toLowerCase() : p
  if (pp === bb) return ''
  const prefix = bb.endsWith('/') ? bb : `${bb}/`
  return pp.startsWith(prefix) ? p.slice(prefix.length) : null
}

/** The real form of a path that may not exist yet: its nearest existing ancestor resolved, the rest appended. */
export async function realish(fs: ScopeFs, path: string): Promise<string> {
  const full = resolve(path)
  const rest: string[] = []
  let current = full
  for (let depth = 0; depth < 64; depth++) {
    const real = await fs.realpath(current)
    if (real !== null) return rest.length === 0 ? real : join(real, ...rest.reverse())
    const parent = dirname(current)
    if (parent === current) break
    rest.push(current.slice(parent.length).replace(/^[\\/]+/u, ''))
    current = parent
  }
  return full
}

/**
 * The worktree folder holding `path` when it is a git worktree of the repository: the nearest
 * ancestor with a `.git` file whose `gitdir:` points into `<repoRoot>/.git/worktrees/`.
 *
 * `repoRoot` may name several forms of the same root (the raw path the workspace was opened by
 * and its real path): git writes the gitdir as a real absolute path, so a workspace opened through
 * a junction, symlink or subst drive is only matched by its real form. The gitdir itself is also
 * tried in its real form (a gitdir written through a link).
 */
export async function worktreeOf(fs: ScopeFs, path: string, repoRoot: string | readonly string[], caseless = process.platform === 'win32'): Promise<string | null> {
  let current = dirname(resolve(path))
  const roots = typeof repoRoot === 'string' ? [repoRoot] : repoRoot
  const gitDirs = [...new Set(roots.map(root => norm(join(root, '.git', 'worktrees'))))]
  const inside = (target: string): boolean => gitDirs.some(gitDir => within(gitDir, target, caseless) !== null)
  for (let depth = 0; depth < 32; depth++) {
    const text = await fs.readText(join(current, '.git'))
    if (text !== null) {
      const match = /^gitdir:\s*(.+?)\s*$/mu.exec(text)
      if (match === null) return null
      const target = isAbsolute(match[1]!) ? match[1]! : resolve(current, match[1]!)
      if (inside(target)) return current
      const realTarget = await fs.realpath(target)
      return realTarget !== null && inside(realTarget) ? current : null
    }
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
  return null
}

/** One written path made workspace-relative, or null when it lies outside every base. */
export async function relativeWrite(fs: ScopeFs, path: string, bases: readonly string[], repoRoot: string, caseless = process.platform === 'win32'): Promise<string | null> {
  const real = await realish(fs, path)
  for (const base of bases) {
    const realBase = await fs.realpath(base) ?? resolve(base)
    const rel = within(realBase, real, caseless)
    if (rel !== null) return rel
  }
  // The repository root in its raw and its real form (resolved once per path): the worktree's
  // gitdir names the real one when the workspace was opened through a link.
  const realRepo = await fs.realpath(repoRoot) ?? resolve(repoRoot)
  const worktree = await worktreeOf(fs, real, [repoRoot, realRepo], caseless)
  if (worktree !== null) {
    const rel = within(await fs.realpath(worktree) ?? worktree, real, caseless)
    if (rel !== null) return rel
  }
  return null
}

// ---- the engine --------------------------------------------------------------------------------

export interface EngineInput {
  role: string
  /** Display name for the denial sentence. */
  display: string
  /** What the role may write, in words. */
  writes: string
  scopes: readonly string[]
  paths: readonly string[]
  bases: readonly string[]
  repoRoot: string
}

/** The verdict for one write call: the first written path outside the role's scope denies it. */
export async function judgeScope(fs: ScopeFs, input: EngineInput, caseless = process.platform === 'win32'): Promise<GuardVerdict> {
  for (const path of input.paths) {
    if (path === '') continue
    const rel = await relativeWrite(fs, path, input.bases, input.repoRoot, caseless)
    if (rel === null) return { deny: `The ${input.display} agent writes only inside the workspace; ${clipPath(path)} is outside it.` }
    if (!inScope(input.scopes, rel, caseless)) {
      const shown = rel === '' ? 'the workspace root' : rel
      return {
        deny: input.writes === 'nothing'
          ? `The ${input.display} agent changes no files; the write to ${clipPath(shown)} was refused.`
          : `The ${input.display} agent may write only ${input.writes}; ${clipPath(shown)} is outside that scope.`,
      }
    }
  }
  return undefined
}

const clipPath = (path: string): string => (path.length > 160 ? `...${path.slice(-157)}` : path).split(sep).join('/')

/** What the provider needs from the host besides the registries. */
export interface ScopeHost {
  fs: ScopeFs
  /** The governing workspace root and its configured lifecycle folders. */
  paths(call: WriteCall): ScopePaths
  repoRoot(call: WriteCall): string
  /** The display name of the caller's tag (the role id when untagged). */
  display(call: WriteCall): string
}

export const ENGINE_ID = 'aidlc-agents'

/**
 * The one provider A12 registers: `scopes` answers for the general roles; `check` is the engine,
 * applied to whatever scope the first provider that knows the caller's role gives (general roles
 * here, campaign roles from A13's provider).
 */
export function writeScopeEngine(registries: Pick<Registries, 'scopesFor'>, host: ScopeHost): WriteScopeProvider {
  return {
    id: ENGINE_ID,
    scopes(role: string, call: WriteCall): readonly string[] | undefined {
      return generalScopes(role, host.paths(call))
    },
    async check(call: WriteCall): Promise<GuardVerdict> {
      const role = call.role
      if (role === null || call.writes.length === 0) return undefined
      const scopes = registries.scopesFor(role, call)
      if (scopes === undefined) return undefined
      const general = generalRole(role)
      const display = host.display(call)
      const writes = general !== undefined ? writesText(role) : scopes.length === 0 ? 'nothing' : 'what its role allows'
      const repoRoot = host.repoRoot(call)
      return judgeScope(host.fs, { role, display, writes, scopes, paths: call.writes, bases: [call.root, repoRoot], repoRoot })
    },
  }
}
