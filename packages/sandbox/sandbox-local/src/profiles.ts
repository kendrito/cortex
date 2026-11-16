/**
 * Internal platform-profile builders for the local sandbox provider.
 *
 * @module @cortex/sandbox-local/profiles
 */

import { lstatSync } from 'node:fs'
import { join, sep } from 'node:path'
import { grantArgs as landlockGrantArgs } from '@deepseek-ai/node-addon-system/landlock-run'
import { gitGuardComparablePath, gitGuardEntries, gitGuardGaps, workspaceWritableRoots, writableRoots } from '@cortex/sandbox'
import type { GitGuardEntry, SandboxPolicy } from '@cortex/sandbox'

/**
 * The repository-metadata guard entries a backend that protects real file
 * objects can apply for `roots`: the ones that exist now and are not links
 * (a bind mount or a security descriptor on a link would land on its
 * target, which the entries list separately when it lies inside a root).
 * @param roots - canonical workspace-owned writable roots.
 * @param readOnlyPaths - the policy's per-call read-only paths, held as guard entries too.
 * @returns the existing, non-link guard entries, parents first.
 */
export function materialGitGuards(roots: readonly string[], readOnlyPaths: readonly string[] = []): GitGuardEntry[] {
  return gitGuardEntries(roots, readOnlyPaths).filter(entry => entry.exists && !entry.link)
}

/**
 * The settings files git reads inside the guarded git folders (`config`,
 * `config.worktree`, `commondir` of each existing tree entry, when they are
 * regular files): the files a held-writer probe checks besides the entries
 * themselves, since a write handle opened before the guard applied keeps
 * its access.
 * @param entries - existing, non-link guard entries.
 * @returns the existing settings files inside the guarded trees.
 */
export function gitGuardProbeFiles(entries: readonly GitGuardEntry[]): string[] {
  return entries
    .filter(entry => entry.kind === 'tree')
    .flatMap(entry => ['config', 'config.worktree', 'commondir'].map(name => join(entry.path, name)))
    .filter(path => isRegularFile(path))
}

/** Whether `path` is a regular file now (links not followed). */
function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    // Missing or unreadable: nothing to probe.
    return false
  }
}

/**
 * Whether a backend that protects existing file objects (bwrap binds,
 * Windows security descriptors) holds every repository-metadata guard entry
 * of `roots`: true when the entries have no gaps (`gitGuardGaps`).
 * A root without a repository always has gaps: the root-level `.git` and
 * `HEAD` names do not exist, so such a backend cannot refuse their creation.
 * @param roots - canonical workspace-owned writable roots.
 * @param readOnlyPaths - the policy's per-call read-only paths, held as guard entries too.
 * @param freshIndex - read every git index again (the host pre-run answer), see `gitGuardEntries`.
 * @returns whether no guarded name is left writable for such a backend.
 */
export function gitGuardHeldByObjects(roots: readonly string[], readOnlyPaths: readonly string[] = [], freshIndex = false): boolean {
  return gitGuardGaps(gitGuardEntries(roots, readOnlyPaths, { freshIndex })).length === 0
}

/**
 * Build the bwrap profile arguments for one file-effect policy, including
 * the repository-metadata guard binds under workspace-write.
 * @param policy - file-effect policy to express as bwrap mounts.
 * @returns profile arguments before the trailing separator and command argv.
 */
export function bwrapProfileArgs(policy: SandboxPolicy): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp')
    const roots = workspaceWritableRoots(policy)
    for (const root of roots) args.push('--bind', root, root)
    // Repository-metadata guard, mounted after (over) the writable roots,
    // parents first: each git folder, settings file, gitdir file and
    // per-call read-only path becomes a read-only bind, and each anchor (a folder on the way from a root to
    // one of them) a writable bind onto itself. A mount point cannot be
    // renamed, removed or replaced (EBUSY), so the path to a guarded entry
    // cannot be rebuilt elsewhere, and nothing can be created below a
    // read-only folder bind. A rename across an anchor reports EXDEV, as
    // across any mount (mv falls back to copy and delete).
    for (const entry of materialGitGuards(roots, policy.readOnlyPaths)) {
      args.push(entry.kind === 'anchor' ? '--bind' : '--ro-bind', entry.path, entry.path)
    }
  }
  return args
}

/**
 * Build the Landlock launcher grants for one file-effect policy.
 * @param policy - file-effect policy to express as Landlock allow-list grants.
 * @returns launcher grant arguments before the trailing separator and command argv.
 */
export function landlockProfileArgs(policy: SandboxPolicy): string[] {
  const readWrite = ['/dev/null']
  if (policy.mode === 'workspace-write') {
    readWrite.push('/tmp', ...workspaceWritableRoots(policy))
  }
  return landlockGrantArgs({ readOnly: ['/'], readWrite })
}

/** Quote one path as an SBPL string literal. */
function sbplString(path: string): string {
  return `"${path.replaceAll('\\', String.raw`\\`).replaceAll('"', String.raw`\"`)}"`
}

/**
 * Escape one literal path piece for an SBPL `#"..."` regex: regex
 * metacharacters get a backslash, and a double quote (which would end the
 * raw string) becomes `.`, which can only widen a deny.
 */
function sbplRegexLiteral(text: string): string {
  return text.replace(/[.[\]()*+?{}|^$\\]/gu, String.raw`\$&`).replaceAll('"', '.')
}

/**
 * The SBPL filter for one guard entry. SBPL `literal` and `subpath` match
 * case-sensitively, while default APFS folds case: a name that does not
 * exist yet (`.git/COMMONDIR`, a missing include target) could be created
 * in another case and git would then read it. So the part below the root
 * matches every letter in either case; the root keeps its canonical
 * spelling (the writable-root allow is case-sensitive too, so only that
 * spelling is writable at all). A tree also matches everything below it; a
 * file or an anchor matches that exact name only, so an anchor folder cannot
 * be renamed, removed or replaced (by a link to a folder the child controls,
 * say) while files inside it stay writable.
 * @param entry - the guard entry.
 * @param roots - the workspace-owned roots the entries were computed for.
 * @returns the SBPL regex filter.
 */
function seatbeltGuardFilter(entry: GitGuardEntry, roots: readonly string[]): string {
  const comparable = gitGuardComparablePath(entry.path, 'darwin')
  // gitGuardEntries lists paths inside a root only; the longest root wins.
  // A root ending in the separator (the filesystem root) loses it here, so
  // the part below always starts with one.
  const root = roots
    .map(candidate => candidate.replace(/[\\/]+$/u, ''))
    .filter(candidate => comparable.startsWith(`${gitGuardComparablePath(candidate, 'darwin')}${sep}`))
    .reduce((longest, candidate) => candidate.length > longest.length ? candidate : longest, '')
  const below = entry.path.slice(root.length)
  const folded = sbplRegexLiteral(below).replace(/[a-z]/giu, letter => `[${letter.toLowerCase()}${letter.toUpperCase()}]`)
  return `(regex #"^${sbplRegexLiteral(root)}${folded}${entry.kind === 'tree' ? '(/.*)?' : ''}$")`
}

/**
 * Build the sandbox-exec arguments and SBPL profile for one policy. The
 * workspace-owned writable roots (workspace plus explicit extra directories)
 * come from the shared {@link writableRoots} helper (canonical, deduplicated)
 * so the Seatbelt grant and the in-process fs fence
 * (`@cortex/fs-sandbox`) can never drift apart; the helper adds the
 * documented Seatbelt temp areas. The repository-metadata guard
 * (`gitGuardEntries`) is denied by name after the allow, as the fence does,
 * case-insensitively below the root.
 * @param policy - file-effect policy to express as an SBPL profile.
 * @returns sandbox-exec arguments before the trailing separator and command argv.
 */
export function seatbeltProfileArgs(policy: SandboxPolicy): string[] {
  const forms = ['(version 1)', '(allow default)', '(deny file-write*)', `(allow file-write* (literal ${sbplString('/dev/null')}))`]
  const roots = writableRoots(policy)
  if (roots.length > 0) {
    forms.push(`(allow file-write* ${roots.map(root => `(subpath ${sbplString(root)})`).join(' ')})`)
    // Repository-metadata guard: SBPL's last matching rule wins, so this deny
    // after the allow carves the guarded names (and the policy's per-call
    // read-only paths) out of the writable roots, by name, whether or not
    // they exist yet.
    const guardedRoots = workspaceWritableRoots(policy)
    const guards = gitGuardEntries(guardedRoots, policy.readOnlyPaths)
    if (guards.length > 0) {
      forms.push(`(deny file-write* ${guards.map(entry => seatbeltGuardFilter(entry, guardedRoots)).join(' ')})`)
    }
  }
  return ['-p', forms.join(' ')]
}
