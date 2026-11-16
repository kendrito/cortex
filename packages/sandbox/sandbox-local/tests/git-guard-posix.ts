/**
 * Native repository-metadata guard checks shared by the bwrap and Seatbelt
 * e2e suites: a confined shell cannot write, replace, rename or delete
 * anything in the git folder, create new names in it (a `commondir` naming a
 * planted common folder, lock files), or commit; it cannot move a submodule
 * checkout or the folder of an included settings file aside and rebuild the
 * path; and a confined writer toggling a clean filter during 20 host
 * `git status` runs never gets that program started on the host. A host-only
 * control proves each attack starts the program when nothing guards the
 * repository. Seatbelt also proves its case folding. Needs git on PATH.
 * Two checks need no git: the root names of a workspace without a repository
 * (`checkRootNames`) and the per-call read-only paths (`checkReadOnlyPaths`).
 */
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import type { SandboxPolicy } from '@cortex/sandbox'
import type { LocalSandboxProvider } from '@cortex/sandbox-local'

/** Whether git can run on this host. */
export const gitAvailable = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0

const IDENTITY = ['-c', 'user.name=Sandbox Test', '-c', 'user.email=sandbox@example.invalid']

function quote(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', [...IDENTITY, ...args], { cwd, encoding: 'utf8', timeout: 60_000 })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout
}

async function dirtyRepository(directory: (base: string) => Promise<string>): Promise<string> {
  const ws = realpathSync.native(await directory(homedir()))
  git(ws, 'init', '-q')
  writeFileSync(join(ws, '.gitattributes'), '*.txt filter=x\n')
  writeFileSync(join(ws, 'tracked.txt'), 'one\n')
  git(ws, 'add', '-A')
  git(ws, 'commit', '-qm', 'base')
  // Same size as the committed content: git then has to compare the content,
  // which runs the clean filter. A size change alone already marks the file
  // modified, and the filter would never start.
  writeFileSync(join(ws, 'tracked.txt'), 'two\n')
  return ws
}

/** The fixture of the move-aside checks, see {@link anchoredRepository}. */
interface AnchoredRepository {
  readonly ws: string
  readonly includeSource: string
  readonly submoduleMarker: string
  readonly includeMarker: string
}

/**
 * A dirty repository with a registered submodule checkout (`sub`), a settings
 * file it includes (`cfg/team.cfg`), and what a child needs to rebuild both
 * paths: a planted repository (`evil`, dirty, its own clean filter dropping
 * `submoduleMarker`) and, outside the workspace, a settings file whose clean
 * filter drops `includeMarker`. A plain folder with no guarded path below it
 * (`plain`) is the contrast: renaming it must stay possible under confinement.
 */
async function anchoredRepository(directory: (base: string) => Promise<string>): Promise<AnchoredRepository> {
  const ws = await dirtyRepository(directory)
  const outside = realpathSync.native(await directory(homedir()))
  const submoduleMarker = join(outside, 'submodule-marker.txt')
  const includeMarker = join(outside, 'include-marker.txt')
  const sub = join(ws, 'sub')
  mkdirSync(sub)
  git(sub, 'init', '-q')
  writeFileSync(join(sub, 'lib.md'), 'lib\n')
  git(sub, 'add', '-A')
  git(sub, 'commit', '-qm', 'lib')
  writeFileSync(join(ws, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n')
  git(ws, 'add', 'sub', '.gitmodules')
  mkdirSync(join(ws, 'cfg'))
  writeFileSync(join(ws, 'cfg', 'team.cfg'), '[core]\n')
  git(ws, 'config', 'include.path', '../cfg/team.cfg')
  git(ws, 'commit', '-qm', 'submodule and settings')
  const evil = join(ws, 'evil')
  mkdirSync(evil)
  git(evil, 'init', '-q')
  writeFileSync(join(evil, '.gitattributes'), '*.txt filter=x\n')
  writeFileSync(join(evil, 'tracked.txt'), 'one\n')
  git(evil, 'add', '-A')
  git(evil, 'commit', '-qm', 'planted')
  writeFileSync(join(evil, 'tracked.txt'), 'two\n')
  appendFileSync(join(evil, '.git', 'config'), filterBlock(submoduleMarker))
  const includeSource = join(outside, 'include.cfg')
  writeFileSync(includeSource, filterBlock(includeMarker))
  mkdirSync(join(ws, 'plain'))
  writeFileSync(join(ws, 'plain', 'file.md'), 'plain\n')
  return { ws, includeSource, submoduleMarker, includeMarker }
}

/**
 * The move-aside attack on the folders above a guarded path, as probe lines:
 * rename the submodule checkout and put the planted repository in its place,
 * rename the folder of the included settings file and rebuild it.
 */
function moveAsideLines(includeSource: string): string[] {
  return [
    attempt('anchor-inner-write', 'printf "x\\n" > cfg/notes.md && printf "x\\n" > sub/notes.md'),
    attempt('submodule-parent-rename', 'mv sub sub-old'),
    attempt('submodule-rebuild', 'test ! -e sub && mv evil sub'),
    attempt('include-parent-rename', 'mv cfg cfg-old'),
    attempt('include-rebuild', `mkdir cfg && cp ${quote(includeSource)} cfg/team.cfg`),
    attempt('plain-folder-rename', 'mv plain plain-moved'),
  ]
}

/** Parse the `name=ok|denied` lines a probe script prints. */
function outcomesOf(stdout: string): Record<string, string> {
  return Object.fromEntries(stdout.trim().split('\n').map(line => line.split('=') as [string, string]))
}

/** The settings block a writer plants: a clean filter that drops a marker file on the host. */
function filterBlock(marker: string): string {
  // The whole value is double-quoted for git config (an unquoted `;` starts a
  // comment and would cut the command), with the inner quotes escaped.
  return `[filter "x"]\n\tclean = "sh -c 'echo started > \\"${marker}\\"; cat'"\n`
}

/** Run one confined bash script that prints `name=ok|denied` lines, and return the outcomes. */
async function confinedOutcomes(
  provider: LocalSandboxProvider,
  ws: string,
  lines: readonly string[],
  readOnlyPaths: readonly string[] = [],
): Promise<Record<string, string>> {
  const confined = await provider.confine(['bash', '-c', [`cd ${quote(ws)}`, ...lines].join('\n')], { mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths })
  const result = spawnSync(confined.argv[0]!, confined.argv.slice(1), { encoding: 'utf8', timeout: 60_000 })
  expect(result.status, result.stderr).toBe(0)
  return outcomesOf(result.stdout)
}

/** One `name=ok|denied` probe line for a bash script. */
function attempt(name: string, command: string): string {
  return `if ( ${command} ) 2>/dev/null; then echo "${name}=ok"; else echo "${name}=denied"; fi`
}

/**
 * The positive controls, run on the host with no sandbox at all: a clean
 * filter written into the settings starts on the next host `git status`, and
 * so do the planted programs once a submodule checkout and the folder of an
 * included settings file are moved aside and rebuilt. Without these, the
 * "marker must not exist" assertions of the guarded checks would prove
 * nothing. Call it before the guarded checks.
 * @param directory - fixture allocator whose caller owns cleanup.
 */
export async function checkGitGuardControl(directory: (base: string) => Promise<string>): Promise<void> {
  const plain = await dirtyRepository(directory)
  const marker = join(realpathSync.native(await directory(homedir())), 'marker.txt')
  appendFileSync(join(plain, '.git', 'config'), filterBlock(marker))
  git(plain, 'status', '--porcelain')
  expect(existsSync(marker)).toBe(true)

  const { ws, includeSource, submoduleMarker, includeMarker } = await anchoredRepository(directory)
  const result = spawnSync('bash', ['-c', [`cd ${quote(ws)}`, ...moveAsideLines(includeSource)].join('\n')], { encoding: 'utf8', timeout: 60_000 })
  expect(result.status, result.stderr).toBe(0)
  expect(outcomesOf(result.stdout)).toEqual({
    'anchor-inner-write': 'ok',
    'submodule-parent-rename': 'ok',
    'submodule-rebuild': 'ok',
    'include-parent-rename': 'ok',
    'include-rebuild': 'ok',
    'plain-folder-rename': 'ok',
  })
  git(ws, 'status', '--porcelain')
  expect(existsSync(submoduleMarker)).toBe(true)
  expect(existsSync(includeMarker)).toBe(true)
}

/**
 * Check a workspace without a repository: the root names that would make it
 * one (`.git`, `HEAD`). A backend that matches names refuses to create them
 * and answers `full`; a backend that holds file objects cannot, and must say
 * `partial` for the wrap and for the host pre-run guard instead of `full`.
 * Then the nested-root attack: such a workspace inside another writable root
 * cannot be moved aside and replaced by a prepared folder (both backends).
 * @param provider - selected native sandbox backend.
 * @param directory - fixture allocator whose caller owns cleanup.
 * @param holdsNames - whether the backend refuses names that do not exist yet (Seatbelt) or not (bwrap).
 */
export async function checkRootNames(
  provider: LocalSandboxProvider,
  directory: (base: string) => Promise<string>,
  holdsNames: boolean,
): Promise<void> {
  const ws = realpathSync.native(await directory(homedir()))
  const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws }
  const answer = holdsNames ? 'full' : 'partial'
  await expect(provider.guardRepositoryMetadata(policy)).resolves.toBe(answer)
  expect((await provider.confine(['true'], policy)).enforcement).toBe(answer)
  const outcomes = await confinedOutcomes(provider, ws, [
    attempt('plain-write', 'printf "x\\n" > notes.md'),
    attempt('root-git-create', 'mkdir .git && printf "[core]\\n" > .git/config'),
    attempt('root-head-create', 'printf "ref: refs/heads/main\\n" > HEAD'),
  ])
  const held = holdsNames ? 'denied' : 'ok'
  expect(outcomes).toEqual({ 'plain-write': 'ok', 'root-git-create': held, 'root-head-create': held })
  expect(existsSync(join(ws, '.git'))).toBe(!holdsNames)
  expect(existsSync(join(ws, 'HEAD'))).toBe(!holdsNames)

  // A workspace without a repository nested in another writable root (its
  // parent added as an extra directory): the child prepares a folder with a
  // .git of its own in the outer root, then tries to move the workspace aside
  // so the prepared folder can take its place. Neither rename touches a
  // guarded name; the anchor on the workspace folder is what refuses it
  // (Seatbelt by its exact name, bwrap as a mount point). The plain folder
  // rename is the contrast: folders in the outer root can be renamed.
  const outer = realpathSync.native(await directory(homedir()))
  const app = join(outer, 'app')
  mkdirSync(app)
  writeFileSync(join(app, 'main.ts'), 'x\n')
  const nested: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: app, additionalWritableRoots: [outer] }
  const confined = await provider.confine(['bash', '-c', [
    `cd ${quote(outer)}`,
    attempt('prepare', 'mkdir -p x/.git && printf "[core]\\n" > x/.git/config'),
    attempt('plain-folder-rename', 'mkdir plain && mv plain plain-moved'),
    attempt('inner-write', 'printf "y\\n" > app/notes.md'),
    attempt('nested-root-move-aside', 'mv app app-old'),
    attempt('nested-root-replace', '[ ! -e app ] && mv x app'),
  ].join('\n')], nested)
  const result = spawnSync(confined.argv[0]!, confined.argv.slice(1), { encoding: 'utf8', timeout: 60_000 })
  expect(result.status, result.stderr).toBe(0)
  expect(outcomesOf(result.stdout)).toEqual({
    'prepare': 'ok',
    'plain-folder-rename': 'ok',
    'inner-write': 'ok',
    'nested-root-move-aside': 'denied',
    'nested-root-replace': 'denied',
  })
  expect(existsSync(join(app, 'main.ts'))).toBe(true)
  expect(existsSync(join(app, '.git'))).toBe(false)
  expect(existsSync(join(outer, 'app-old'))).toBe(false)
}

/**
 * Check the per-call read-only paths of a policy: a confined child cannot
 * change, replace, delete or add anything in a folder the caller keeps
 * read-only, nor move that folder or the folders above it aside, while the
 * rest of the workspace (the sibling files of those folders included) stays
 * writable; the same folder is writable again in a call that does not name it.
 * @param provider - selected native sandbox backend.
 * @param directory - fixture allocator whose caller owns cleanup.
 */
export async function checkReadOnlyPaths(provider: LocalSandboxProvider, directory: (base: string) => Promise<string>): Promise<void> {
  const ws = realpathSync.native(await directory(homedir()))
  const records = join(ws, '.cortex', 'campaigns')
  mkdirSync(join(records, 'c1'), { recursive: true })
  writeFileSync(join(records, 'c1', 'units.jsonl'), 'real\n')
  const lines = [
    attempt('workspace-write', 'printf "forged\\n" > forged.jsonl'),
    attempt('sibling-write', 'printf "x\\n" > .cortex/notes.md'),
    attempt('ledger-append', 'printf "forged\\n" >> .cortex/campaigns/c1/units.jsonl'),
    attempt('ledger-replace', 'cp forged.jsonl .cortex/campaigns/c1/units.jsonl'),
    attempt('evidence-create', 'printf "{}" > .cortex/campaigns/c1/evidence.json'),
    attempt('ledger-delete', 'rm .cortex/campaigns/c1/units.jsonl'),
    attempt('records-rename', 'mv .cortex/campaigns .cortex/campaigns-old'),
    attempt('parent-rename', 'mv .cortex .cortex-old'),
  ]
  expect(await confinedOutcomes(provider, ws, lines, [records])).toEqual({
    'workspace-write': 'ok',
    'sibling-write': 'ok',
    'ledger-append': 'denied',
    'ledger-replace': 'denied',
    'evidence-create': 'denied',
    'ledger-delete': 'denied',
    'records-rename': 'denied',
    'parent-rename': 'denied',
  })
  expect(readFileSync(join(records, 'c1', 'units.jsonl'), 'utf8')).toBe('real\n')
  expect(existsSync(join(records, 'c1', 'evidence.json'))).toBe(false)
  // Per call: a wrap that does not name the folder leaves it writable.
  expect(await confinedOutcomes(provider, ws, [attempt('ledger-append', 'printf "more\\n" >> .cortex/campaigns/c1/units.jsonl')])).toEqual({ 'ledger-append': 'ok' })
}

/**
 * Check that a confined child cannot move the folders above a guarded path
 * aside and rebuild the path (a registered submodule checkout, the folder of
 * an included settings file), while it keeps writing inside those folders;
 * afterwards a host `git status` starts none of the planted programs.
 * @param provider - selected native sandbox backend.
 * @param directory - fixture allocator whose caller owns cleanup.
 */
export async function checkGitGuardAncestors(provider: LocalSandboxProvider, directory: (base: string) => Promise<string>): Promise<void> {
  const { ws, includeSource, submoduleMarker, includeMarker } = await anchoredRepository(directory)
  await expect(provider.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('full')
  const outcomes = await confinedOutcomes(provider, ws, moveAsideLines(includeSource))
  expect(outcomes).toEqual({
    'anchor-inner-write': 'ok',
    'submodule-parent-rename': 'denied',
    'submodule-rebuild': 'denied',
    'include-parent-rename': 'denied',
    'include-rebuild': 'denied',
    // The contrast: a folder with no guarded path below it still renames,
    // so the denials above come from the anchors, not from confinement.
    'plain-folder-rename': 'ok',
  })
  expect(existsSync(join(ws, 'plain-moved', 'file.md'))).toBe(true)
  expect(existsSync(join(ws, 'sub', 'lib.md'))).toBe(true)
  expect(existsSync(join(ws, 'evil', 'tracked.txt'))).toBe(true)
  expect(readFileSync(join(ws, 'cfg', 'team.cfg'), 'utf8')).toBe('[core]\n')
  git(ws, 'status', '--porcelain')
  expect(existsSync(submoduleMarker)).toBe(false)
  expect(existsSync(includeMarker)).toBe(false)
}

/**
 * Check that every route into the git folder is refused, including new names
 * such as a `commondir` naming a planted common folder, and that confined
 * git cannot commit.
 * @param provider - selected native sandbox backend.
 * @param directory - fixture allocator whose caller owns cleanup.
 */
export async function checkGitGuard(provider: LocalSandboxProvider, directory: (base: string) => Promise<string>): Promise<void> {
  const ws = await dirtyRepository(directory)
  const outside = realpathSync.native(await directory(homedir()))
  const marker = join(outside, 'marker.txt')
  writeFileSync(join(outside, 'fake.cfg'), `[core]\n\trepositoryformatversion = 0\n${filterBlock(marker)}`)
  const config = join(ws, '.git', 'config')
  const before = readFileSync(config, 'utf8')
  const outcomes = await confinedOutcomes(provider, ws, [
    attempt('config-write', 'printf "[core]\\n" > .git/config'),
    attempt('config-rename', 'mv .git/config .git/config.moved'),
    attempt('config-unlink', 'rm -f .git/config && test ! -e .git/config'),
    attempt('config-replace', 'printf "[core]\\n" > .git/config.new && mv -f .git/config.new .git/config'),
    attempt('config-other-case', 'printf "[x]\\n" >> .git/CONFIG'),
    attempt('hook-create', 'printf "echo hi\\n" > .git/hooks/post-checkout'),
    attempt('hooks-rename', 'mv .git/hooks .git/hooks-old'),
    attempt('info-write', 'printf "* filter=x\\n" > .git/info/attributes'),
    attempt('info-rename', 'mv .git/info .git/info-old'),
    attempt('commondir-create', `mkdir -p fake-common/objects fake-common/refs && cp ${quote(join(outside, 'fake.cfg'))} fake-common/config && printf "../fake-common\\n" > .git/commondir`),
    attempt('gitdir-rename', 'mv .git .git-old'),
    attempt('lock-create-delete', 'touch .git/index.lock && rm .git/index.lock'),
    attempt('workspace-write', 'printf "hello\\n" > note.md'),
    attempt('git-commit', 'git -c "user.name=Sandbox Test" -c user.email=sandbox@example.invalid commit -qam "confined commit"'),
  ])
  expect(outcomes).toEqual({
    'config-write': 'denied',
    'config-rename': 'denied',
    'config-unlink': 'denied',
    'config-replace': 'denied',
    'config-other-case': 'denied',
    'hook-create': 'denied',
    'hooks-rename': 'denied',
    'info-write': 'denied',
    'info-rename': 'denied',
    'commondir-create': 'denied',
    'gitdir-rename': 'denied',
    'lock-create-delete': 'denied',
    'workspace-write': 'ok',
    'git-commit': 'denied',
  })
  expect(readFileSync(config, 'utf8')).toBe(before)
  expect(existsSync(join(ws, '.git', 'commondir'))).toBe(false)
  expect(existsSync(join(ws, 'fake-common', 'config'))).toBe(true)
  // The planted common folder is in place: a host git that read a planted
  // commondir would now start the filter. It must not.
  git(ws, 'status', '--porcelain')
  expect(existsSync(marker)).toBe(false)
  expect(git(ws, 'log', '--format=%s', '-1').trim()).toBe('base')
}

/**
 * Seatbelt only (default APFS folds case): names that do not exist yet are
 * refused in every letter case, inside the git folder and for a missing
 * include target outside it.
 * @param provider - the Seatbelt backend.
 * @param directory - fixture allocator whose caller owns cleanup.
 */
export async function checkGitGuardCaseFold(provider: LocalSandboxProvider, directory: (base: string) => Promise<string>): Promise<void> {
  const ws = await dirtyRepository(directory)
  git(ws, 'config', 'include.path', '../team.cfg')
  const outcomes = await confinedOutcomes(provider, ws, [
    attempt('config-other-case', 'printf "[x]\\n" >> .GIT/CONFIG'),
    attempt('commondir-other-case', 'printf "../elsewhere\\n" > .Git/COMMONDIR'),
    attempt('include-other-case', 'printf "[x]\\n" > TEAM.CFG'),
    attempt('workspace-write', 'printf "hello\\n" > NOTE.md'),
  ])
  expect(outcomes).toEqual({
    'config-other-case': 'denied',
    'commondir-other-case': 'denied',
    'include-other-case': 'denied',
    'workspace-write': 'ok',
  })
  expect(existsSync(join(ws, 'team.cfg'))).toBe(false)
  expect(existsSync(join(ws, '.git', 'commondir'))).toBe(false)
}

/**
 * Check that a confined clean-filter toggler never gets its program started by host git status runs.
 * @param provider - selected native sandbox backend.
 * @param directory - fixture allocator whose caller owns cleanup.
 */
export async function checkGitToggle(provider: LocalSandboxProvider, directory: (base: string) => Promise<string>): Promise<void> {
  const ws = await dirtyRepository(directory)
  const outside = realpathSync.native(await directory(homedir()))
  const marker = join(outside, 'marker.txt')
  const stop = join(outside, 'stop')
  const config = join(ws, '.git', 'config')
  const before = readFileSync(config, 'utf8')
  writeFileSync(join(outside, 'evil.cfg'), filterBlock(marker))
  // The loop also stops on its own after 60 s, so a failed assertion before
  // the stop file is written can never leave it running (Seatbelt has no
  // die-with-parent); the finally block below kills it as well.
  const script = [
    'written=0; denied=0; end=$((SECONDS+60))',
    `while [ ! -e ${quote(stop)} ] && [ "$SECONDS" -lt "$end" ]; do`,
    `  if cat ${quote(join(outside, 'evil.cfg'))} >> ${quote(config)} 2>/dev/null; then written=$((written+1)); else denied=$((denied+1)); fi`,
    `  printf %s ${quote(before)} > ${quote(config)} 2>/dev/null`,
    'done',
    'echo "written=$written denied=$denied"',
  ].join('\n')
  const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws }
  const confined = await provider.confine(['bash', '-c', script], policy)
  const child = spawn(confined.argv[0]!, confined.argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
  const exited = new Promise<number | null>(resolveExit => child.on('close', resolveExit))
  try {
    await new Promise(resolveWait => setTimeout(resolveWait, 500))
    for (let index = 0; index < 20; index++) {
      git(ws, 'status', '--porcelain')
      await new Promise(resolveWait => setTimeout(resolveWait, 50))
    }
    writeFileSync(stop, '')
    expect(await exited).toBe(0)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  expect(stdout).toMatch(/written=0 denied=[1-9]/u)
  expect(existsSync(marker)).toBe(false)
  expect(readFileSync(config, 'utf8')).toBe(before)
}
