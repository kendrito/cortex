// The vendored kit, run for real (MASTER-PLAN A.6, E.2 A02, F.1 "a real-kit suite against the
// vendored kit, always on"). Needs Python 3.11 or newer (AIDLC_PYTHON may name it); without one the
// suite fails, it is never skipped. Everything runs in temporary folders with an empty git config,
// so no personal git identity reaches a written file. Nothing reaches the network: doctor runs with
// CI=1 (its only network probe is skipped) and a PATH holding only Python and git.
//
// Checks: --version; adoption.plan of the vendored copy equals the whole kit's (VENDORED.json, and
// the live source when AIDLC_KIT_SOURCE is set); `init --agent generic` for the three modes writes
// what its preview listed and only the generic adapter; maker names in written files are recorded in
// kit/NAMES-REPORT.json; status, resume and check JSON on a fresh workspace carry none; a handoff
// with adapter `generic` is accepted by resume and a full check (and `cortex` is not); the upgrade
// preview parses into a SetupPlan and writes nothing; no __pycache__ appears in the kit.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { validateSetupPlan } from '../../src/contract/index.js'
import {
  ADOPTION_MODES, ADOPTION_PLAN_PY, GIT_NO_FETCH_ENV, HANDOFF_ADAPTER, INIT_EXTRA_FILES, MAKER_NAMES, NO_GIT_DIR, NO_HOOKS_DIR, buildKitCall, createKitRunner, createPythonProbe, createReviewKeySource, findMakerNames,
  findMakerNamesInJson, hasKitMarkers, inspectWorkspaceGit, kitArgv, kitProcessEnv, kitPython, locateKit, nodeSpawner, parseInitPreview, parseKitJson, parseUpgradePreview, probeExec, processEnv,
} from '../../src/kit/index.js'
import type { AdoptionMode, JsonNameHit, KitFound, KitOk, KitOutcome, KitRunner, PythonFound } from '../../src/kit/index.js'
import { kitDir, readVendored, tempDir, walkDirs, walkFiles } from './helpers.js'

const TIMEOUT = { timeout: 600_000 }
const vendored = readVendored()
let tmp: { path: string; remove(): void }
let extraEnv: Record<string, string>
let python: PythonFound
let kit: KitFound
let runner: KitRunner
const workspaces: Partial<Record<AdoptionMode, string>> = {}

interface NamesReport {
  v: 1
  kit: { version: string; sourceCommit: string }
  names: readonly string[]
  written: Record<string, { files: number; named: number; hits: { path: string; names: Record<string, number> }[] }>
  json: Record<string, { at: string; names: Record<string, number> }[]>
  note: string
}
const report: NamesReport = {
  v: 1, kit: { version: vendored.version, sourceCommit: vendored.sourceCommit }, names: MAKER_NAMES, written: {}, json: {},
  note: 'Written by test/kit/real-kit.test.ts: files a fresh `init --agent generic` writes that name another agent product or its maker, per adoption mode, and hits in the kit JSON (status, resume and check reach the pane and must have none; doctor never runs in Cortex and is recorded only).',
}

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
const ok = (outcome: KitOutcome, what: string): KitOk => {
  if (!outcome.ok) assert.fail(`${what}: ${outcome.reason.code}: ${outcome.reason.message}\n${outcome.stderr.slice(-2000)}`)
  return outcome
}

function newWorkspace(name: string): string {
  const ws = join(tmp.path, name)
  mkdirSync(ws, { recursive: true })
  const git = spawnSync('git', ['init', '-q'], { cwd: ws, env: processEnv(process.env, ws, extraEnv), encoding: 'utf8', windowsHide: true })
  assert.equal(git.status, 0, `git init: ${git.stderr ?? ''}`)
  return ws
}

const workspaceFiles = (ws: string) => walkFiles(ws, rel => rel === '.git' || rel.startsWith('.git/'))

async function pythonJson(argv: string[], env: Record<string, string>, cwd: string): Promise<{ code: number | null; json: unknown; stderr: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120_000)
  try {
    const result = await nodeSpawner().run({ argv, cwd, env, signal: controller.signal, maxStdout: 16 << 20, maxStderr: 1 << 20 })
    const parsed = parseKitJson(result.stdout)
    return { code: result.code, json: parsed.ok ? parsed.value : undefined, stderr: result.stderr + (result.error ?? '') }
  } finally {
    clearTimeout(timer)
  }
}

async function adoptionPlans(kitRoot: string): Promise<Record<string, string[]>> {
  const result = await pythonJson([...python.argv, '-I', '-S', '-B', '-c', ADOPTION_PLAN_PY, kitRoot, join(tmp.path, 'no-such-target')], processEnv(process.env, tmp.path, extraEnv), tmp.path)
  assert.equal(result.code, 0, `adoption.plan: ${result.stderr}`)
  return result.json as Record<string, string[]>
}

before(async () => {
  tmp = tempDir('aidlc-kit-')
  const gitConfig = join(tmp.path, 'empty.gitconfig')
  writeFileSync(gitConfig, '')
  extraEnv = { GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' }
  const probe = createPythonProbe(probeExec(nodeSpawner()))
  const setting = process.env.AIDLC_PYTHON ?? ''
  const found = await probe.get(setting)
  if (!found.ok) throw new Error(`The real-kit suite needs Python 3.11 or newer (set AIDLC_PYTHON): ${found.reason.message}`)
  python = found
  const location = locateKit({ env: {}, home: '' })
  if (!location.ok) throw new Error(`The bundled kit was not found: ${location.reason.message}`)
  kit = location
  // Keyed like the host: every real run below gets the review key from a key file in the temp folder.
  runner = createKitRunner({
    spawner: nodeSpawner(), extraEnv, python: () => probe.get(setting),
    locate: ws => locateKit({ workspace: ws, env: {}, home: '' }),
    reviewKey: createReviewKeySource({ file: keyFile() }),
  })
})

const keyFile = () => join(tmp.path, 'cortex-home', 'aidlc', 'review.key')

after(() => tmp?.remove())

test('the bundled kit is found and runs: --version equals VENDORED.json', TIMEOUT, async () => {
  assert.equal(kit.source, 'bundled')
  assert.equal(kit.root, kitDir())
  assert.equal(kit.version, vendored.version)
  const outcome = ok(await runner.run(tmp.path, { kind: 'version' }), '--version')
  assert.equal(outcome.stdout.trim(), `aidlc ${vendored.version}`)
})

test('completeness: adoption.plan of the vendored copy equals the whole kit for all three modes', TIMEOUT, async () => {
  const plans = await adoptionPlans(kitDir())
  for (const mode of ADOPTION_MODES) {
    assert.deepEqual(plans[mode], vendored.adoption[mode], `${mode}: the vendored copy installs what the whole kit installs`)
    assert.ok((plans[mode] ?? []).includes('aidlc/cli/__main__.py'))
  }
  const [governance, assisted, orchestrated] = ADOPTION_MODES.map(mode => new Set(plans[mode]))
  for (const path of governance ?? []) assert.ok(assisted?.has(path), `assisted includes ${path}`)
  for (const path of assisted ?? []) assert.ok(orchestrated?.has(path), `orchestrated includes ${path}`)
  const source = (process.env.AIDLC_KIT_SOURCE ?? '').trim()
  if (source !== '') {
    assert.ok(hasKitMarkers(source), `AIDLC_KIT_SOURCE is a kit checkout: ${source}`)
    const live = await adoptionPlans(source)
    for (const mode of ADOPTION_MODES) assert.deepEqual(plans[mode], live[mode], `${mode}: equal to the live kit source`)
  }
})

test('init --agent generic for the three modes: the preview is the plan, the install writes it, only the generic adapter', TIMEOUT, async () => {
  for (const mode of ADOPTION_MODES) {
    const ws = newWorkspace(`init-${mode}`)
    workspaces[mode] = ws
    const preview = ok(await runner.run(ws, { kind: 'init', target: ws, mode, profile: 'minimal', dryRun: true }), `${mode} preview`)
    const plan = parseInitPreview(preview.stdout, { workspace: ws, profile: 'minimal', mode, exists: rel => existsSync(join(ws, rel)) })
    const valid = validateSetupPlan(plan)
    assert.deepEqual(valid.ok ? [] : valid.problems, [])
    const kitPaths = plan.files.filter(file => !INIT_EXTRA_FILES.includes(file.path)).map(file => file.path).sort()
    assert.deepEqual(kitPaths, [...(vendored.adoption[mode] ?? [])].sort(), `${mode}: the preview lists the kit's plan`)
    assert.deepEqual(readdirSync(ws).filter(name => name !== '.git'), [], `${mode}: the preview wrote nothing`)

    const install = ok(await runner.run(ws, { kind: 'init', target: ws, mode, profile: 'minimal' }), `${mode} init`)
    const installed = /installed (\d+) kit file/u.exec(install.stdout)
    assert.equal(Number(installed?.[1]), kitPaths.length, `${mode}: the kit installed what it previewed`)
    for (const file of plan.files.filter(entry => entry.action === 'create')) assert.ok(existsSync(join(ws, ...file.path.split('/'))), `${mode}: ${file.path} was written`)
    const expected = ['aidlc/aidlc.config.toml', 'aidlc/core/gates.yml', 'aidlc/templates/task.md', 'AI_AGENT.md',
      ...mode === 'governance' ? [] : ['aidlc/agents/defaults', 'aidlc/packs'],
      ...mode === 'orchestrated' ? ['aidlc/schemas', 'aidlc/workflows'] : []]
    for (const path of expected) assert.ok(existsSync(join(ws, ...path.split('/'))), `${mode}: ${path}`)
    if (mode !== 'governance') assert.ok(readdirSync(join(ws, 'aidlc', 'agents', 'defaults')).some(name => name.endsWith('.yml')), `${mode}: agent defaults`)
    // The other two adapters' files (instruction files, settings folder, instruction copies) are absent.
    const product = MAKER_NAMES[0] as string
    for (const other of ['AGENTS.md', `${product.toUpperCase()}.md`, `.${product}`, join('aidlc', 'agent-instructions')]) assert.ok(!existsSync(join(ws, other)), `${mode}: no ${other}`)
    const roster = JSON.parse(readFileSync(join(ws, 'aidlc', 'team.json'), 'utf8')) as { members: unknown[] }
    assert.deepEqual(roster.members, [], `${mode}: no git identity was written`)

    const files = workspaceFiles(ws)
    const hits = files.flatMap(path => {
      const names = findMakerNames(`${path}\n${readFileSync(join(ws, ...path.split('/'))).toString('utf8')}`)
      return Object.keys(names).length === 0 ? [] : [{ path, names }]
    })
    report.written[mode] = { files: files.length, named: hits.length, hits }
  }
})

test('kit JSON on a fresh generic workspace: no maker name in status, resume or check; doctor recorded', TIMEOUT, async () => {
  const ws = workspaces.governance
  assert.ok(ws !== undefined, 'the init test ran first')
  const strip = [ws, kitDir(), tmp.path, homedir(), ...python.executable === null ? [] : [python.executable, dirname(python.executable)]]
  const outcomes: Record<string, unknown> = {
    status: ok(await runner.run(ws, { kind: 'status' }), 'status').json,
    resume: ok(await runner.run(ws, { kind: 'resume' }), 'resume').json,
    check: ok(await runner.run(ws, { kind: 'check' }), 'check').json,
  }
  const hits: Record<string, JsonNameHit[]> = {}
  for (const [name, json] of Object.entries(outcomes)) hits[name] = findMakerNamesInJson(json, strip)

  // doctor is not a Cortex command (the runner refuses it); it runs here once, offline, for the record.
  const gitDir = (process.env.PATH ?? process.env.Path ?? '').split(delimiter).find(dir => dir !== '' && ['git.exe', 'git'].some(name => {
    try { return statSync(join(dir, name)).isFile() } catch { return false }
  }))
  const pathDirs = [...python.executable === null ? [] : [dirname(python.executable)], ...gitDir === undefined ? [] : [gitDir]]
  const doctorEnv = processEnv(process.env, ws, { ...extraEnv, CI: '1', ...pathDirs.length === 0 ? {} : { PATH: pathDirs.join(delimiter) } })
  const doctorPython = kitPython(python)
  const doctor = await pythonJson(kitArgv(doctorPython, kit.cli, ws, ['doctor', '--json']), doctorEnv, ws)
  assert.ok(doctor.json !== undefined, `doctor --json printed JSON: ${doctor.stderr.slice(-500)}`)
  hits.doctor = findMakerNamesInJson(doctor.json, strip)

  for (const [name, list] of Object.entries(hits)) report.json[name] = list.map(hit => ({ at: hit.at, names: hit.names }))
  const path = join(kitDir(), 'NAMES-REPORT.json')
  const text = JSON.stringify(report, null, 2) + '\n'
  if (!existsSync(path) || readFileSync(path, 'utf8') !== text) writeFileSync(path, text)
  if ((hits.doctor ?? []).length > 0) console.log(`doctor names other agents in ${String(hits.doctor?.length)} places (recorded in kit/NAMES-REPORT.json, not shown by Cortex)`)

  for (const name of ['status', 'resume', 'check']) {
    assert.deepEqual((hits[name] ?? []).map(hit => `${hit.at}: ${hit.text}`), [], `${name} JSON reaches the pane and must not name another agent product`)
  }
})

test('a handoff with adapter "generic" is accepted by resume and a full check; "cortex" is not', TIMEOUT, async () => {
  assert.equal(HANDOFF_ADAPTER, 'generic')
  const ws = newWorkspace('handoff')
  ok(await runner.run(ws, { kind: 'init', target: ws, mode: 'governance', profile: 'standard' }), 'init standard')
  mkdirSync(join(ws, 'aidlc', 'tasks'), { recursive: true })
  writeFileSync(join(ws, 'aidlc', 'tasks', 'task-1-handoff-check.md'), '# Task 1: Handoff check\n\n**Status:** in_progress\n')
  const rel = 'aidlc/agent-handoffs/task-1.json'
  const handoff = (adapter: string) => ({
    schema_version: 1, task_id: 1, task_file: 'aidlc/tasks/task-1-handoff-check.md',
    agent: { name: 'Cortex agent', model: 'test-model', role: 'implementer (Cortex role: coder)', adapter, session_id: '' },
    started_at: '2026-11-13T10:00:00Z', completed_at: '2026-11-13T10:30:00Z',
    commits: [], files_created: [], files_modified: [],
    tests_run: { commands: [{ command: 'node --test', passed: 1, failed: 0, skipped: 0, exit_code: 0 }] },
    rtm_delta: {}, caveats: [],
  })
  mkdirSync(join(ws, 'aidlc', 'agent-handoffs'), { recursive: true })
  const at = (json: unknown) => ((json as { gates?: { findings?: { location: string | null; message: string }[] }[] }).gates ?? [])
    .flatMap(gate => gate.findings ?? []).filter(finding => finding.location === rel)

  writeFileSync(join(ws, ...rel.split('/')), JSON.stringify(handoff(HANDOFF_ADAPTER), null, 2) + '\n')
  const check = ok(await runner.run(ws, { kind: 'check' }), 'check with a generic handoff')
  assert.deepEqual(at(check.json), [], 'no finding on the generic handoff')
  const resume = ok(await runner.run(ws, { kind: 'resume' }), 'resume with a generic handoff')
  assert.ok(resume.json !== null && typeof resume.json === 'object')
  assert.doesNotMatch(JSON.stringify(resume.json), /agent\.adapter/u)

  writeFileSync(join(ws, ...rel.split('/')), JSON.stringify(handoff('cortex'), null, 2) + '\n')
  const control = ok(await runner.run(ws, { kind: 'check' }), 'check with a cortex handoff')
  assert.ok(at(control.json).some(finding => /agent\.adapter/u.test(finding.message)), 'the verifier ran and refuses an unknown adapter')
})

test('upgrade preview on an installed workspace parses into a SetupPlan and writes nothing', TIMEOUT, async () => {
  const ws = workspaces.governance
  assert.ok(ws !== undefined, 'the init test ran first')
  writeFileSync(join(ws, 'aidlc', 'process-flow.md'), `${readFileSync(join(ws, 'aidlc', 'process-flow.md'), 'utf8')}\nA local edit.\n`)
  rmSync(join(ws, 'aidlc', 'standards.md'))
  const before = Object.fromEntries(workspaceFiles(ws).map(path => [path, sha(join(ws, ...path.split('/')))]))
  const outcome = ok(await runner.run(ws, { kind: 'upgrade' }), 'upgrade preview')
  const plan = parseUpgradePreview(outcome.stdout, { workspace: ws, profile: 'minimal', mode: 'governance' })
  const valid = validateSetupPlan(plan)
  assert.deepEqual(valid.ok ? [] : valid.problems, [])
  assert.equal(plan.kind, 'upgrade')
  assert.equal(plan.mode, 'governance')
  assert.ok(plan.files.some(file => file.path === 'aidlc/process-flow.md' && file.action === 'update'), 'the edited file would be replaced')
  assert.ok(plan.files.some(file => file.path === 'aidlc/standards.md' && file.action === 'create'), 'the deleted file would be added')
  const after = Object.fromEntries(workspaceFiles(ws).map(path => [path, sha(join(ws, ...path.split('/')))]))
  assert.deepEqual(after, before, 'the preview wrote nothing')
})

// defects/pass-1-r1.md P1-1: a workspace an agent can write must not make a kit call start the
// agent's program. The fixture plants a monitor program in .git/config, a hook in .git/hooks and, on
// Windows, a fake git.exe at the workspace root (Windows tries the current folder first); plain git
// and plain Python are shown to fall for them, the runner is not.
test('hardened git: status, resume and check leave no marker of a planted monitor, hook or git.exe; diff.external is refused', TIMEOUT, async () => {
  const ws = newWorkspace('git-hardening')
  ok(await runner.run(ws, { kind: 'init', target: ws, mode: 'governance', profile: 'minimal' }), 'init')
  const env = processEnv(process.env, ws, extraEnv)
  const slash = (path: string) => path.split('\\').join('/')
  const markerScript = (name: string): { script: string; marker: string } => {
    const marker = join(tmp.path, `${name}.marker`)
    const script = join(tmp.path, `${name}.sh`)
    writeFileSync(script, `#!/bin/sh\necho fired >> "${slash(marker)}"\nexit 0\n`)
    chmodSync(script, 0o755)
    return { script, marker }
  }
  const monitor = markerScript('fsmonitor')
  const hook = markerScript('hook')
  const added = spawnSync('git', ['add', '-A'], { cwd: ws, env, encoding: 'utf8', windowsHide: true })
  assert.equal(added.status, 0, `git add: ${added.stderr ?? ''}`)
  appendFileSync(join(ws, '.git', 'config'), `[core]\n\tfsmonitor = ${slash(monitor.script)}\n`)
  mkdirSync(join(ws, '.git', 'hooks'), { recursive: true })
  for (const name of ['post-index-change', 'pre-commit', 'post-checkout']) {
    copyFileSync(hook.script, join(ws, '.git', 'hooks', name))
    chmodSync(join(ws, '.git', 'hooks', name), 0o755)
  }

  // Control: plain git runs the planted monitor.
  const plain = spawnSync('git', ['status', '--porcelain'], { cwd: ws, env, encoding: 'utf8', windowsHide: true })
  assert.equal(plain.status, 0, `git status: ${plain.stderr ?? ''}`)
  assert.ok(existsSync(monitor.marker), 'the fixture is live: plain git status starts the monitor program')
  rmSync(monitor.marker, { force: true })
  rmSync(hook.marker, { force: true })

  if (process.platform === 'win32') {
    const root = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows'
    copyFileSync(join(root, 'System32', 'whoami.exe'), join(ws, 'git.exe'))
    // Control: Python started in the workspace runs the planted git.exe for a bare "git".
    const probe = await pythonJson([...kitPython(python), '-I', '-S', '-B', '-c',
      'import json,subprocess;r=subprocess.run(["git","--version"],capture_output=True,text=True);print(json.dumps(r.stdout.startswith("git version")))'], env, ws)
    assert.equal(probe.json, false, `the fixture is live: a bare git started from the workspace is the planted one (${probe.stderr.slice(-300)})`)
  }

  const status = ok(await runner.run(ws, { kind: 'status' }), 'status')
  assert.ok(status.json !== undefined)
  const resume = ok(await runner.run(ws, { kind: 'resume' }), 'resume')
  const uncommitted = (resume.json as { uncommitted?: unknown }).uncommitted
  assert.ok(Array.isArray(uncommitted), 'resume asked the real git (a planted git.exe would leave "git cannot say")')
  ok(await runner.run(ws, { kind: 'check' }), 'check')
  assert.ok(!existsSync(monitor.marker), 'no monitor program ran')
  assert.ok(!existsSync(hook.marker), 'no hook ran')
  assert.ok(!existsSync(join(kit.root, NO_HOOKS_DIR)), 'the hooks folder git is pointed at does not exist')

  // A repo-local diff program: refused before any spawn.
  const spawns = runner.stats().spawns
  appendFileSync(join(ws, '.git', 'config'), `[diff]\n\texternal = ${slash(monitor.script)}\n`)
  for (const call of [{ kind: 'status' }, { kind: 'resume' }, { kind: 'check' }] as const) {
    const refused = await runner.run(ws, call)
    assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe', call.kind)
    assert.equal(!refused.ok && refused.counted, false)
  }
  assert.equal(runner.stats().spawns, spawns, 'nothing was started')
  assert.ok(!existsSync(monitor.marker))
})

// defects/pass-1-r1.md P1-1, round a1-r2: a nested repository the agent makes under aidlc/tasks/ and
// adds as a gitlink (no .gitmodules entry). Plain `git status` in the workspace runs
// `git status --porcelain=2` inside it, where its own .git/config clean filter runs on a changed
// file. The runner must refuse before any kit process starts.
test('nested repository: a clean filter in an embedded gitlink repository is refused for status, resume and check', TIMEOUT, async () => {
  const ws = newWorkspace('git-nested')
  const sub = join(ws, 'aidlc', 'tasks', 'nested')
  mkdirSync(sub, { recursive: true })
  const subEnv = processEnv(process.env, sub, extraEnv)
  const env = processEnv(process.env, ws, extraEnv)
  const git = (cwd: string, args: string[], gitEnv: Record<string, string>) => {
    const result = spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr ?? ''}`)
  }
  git(sub, ['init', '-q'], subEnv)
  writeFileSync(join(sub, 'a.txt'), 'one\n')
  git(sub, ['add', 'a.txt'], subEnv)
  git(sub, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'one'], subEnv)
  git(ws, ['add', 'aidlc/tasks/nested'], env)
  // A clean nested repository is no reason to refuse.
  ok(await runner.run(ws, { kind: 'version' }), 'version with a clean nested repository')

  const marker = join(tmp.path, 'nested-filter.marker')
  const script = join(tmp.path, 'nested-filter.sh')
  const slash = (path: string) => path.split('\\').join('/')
  writeFileSync(script, `#!/bin/sh\necho fired >> "${slash(marker)}"\ncat\n`)
  chmodSync(script, 0o755)
  appendFileSync(join(sub, '.git', 'config'), `[filter "mark"]\n\tclean = '${slash(script)}'\n`)
  writeFileSync(join(sub, '.gitattributes'), '* filter=mark\n')
  writeFileSync(join(sub, 'a.txt'), 'two\n')

  // Control: plain git in the workspace enters the nested repository and runs its filter.
  const plain = spawnSync('git', ['status', '--porcelain'], { cwd: ws, env, encoding: 'utf8', windowsHide: true })
  assert.equal(plain.status, 0, `git status: ${plain.stderr ?? ''}`)
  assert.ok(existsSync(marker), 'the fixture is live: plain git status in the workspace starts the nested filter program')
  rmSync(marker, { force: true })

  const spawns = runner.stats().spawns
  for (const call of [{ kind: 'status' }, { kind: 'resume' }, { kind: 'check' }] as const) {
    const refused = await runner.run(ws, call)
    assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe', call.kind)
    assert.match(!refused.ok ? refused.reason.message : '', /filter\.mark\.clean in aidlc\/tasks\/nested\/\.git\/config/u)
    assert.equal(!refused.ok && refused.counted, false)
  }
  assert.equal(runner.stats().spawns, spawns, 'nothing was started')
  assert.ok(!existsSync(marker), 'the nested filter program never ran')
})

// defects P1-1, round a3-r1: a workspace with no repository of its own. A background process keeps
// planting a whole repository (a clean filter in its config, an attributes line, a changed lifecycle
// file) into the workspace and taking it away again while `resume` runs `git status`. Unpinned, git
// finds the planted repository and starts the filter program outside any sandbox. The runner pins
// git to what its reading saw (nothing: a GIT_DIR that never exists), and when it does see the
// planted repository the guard of a system that cannot hold it refuses before any process starts.
test('no repository: a writer planting a repository with a filter program during 20 resume calls never gets it started', TIMEOUT, async () => {
  const ws = newWorkspace('git-toggle')
  ok(await runner.run(ws, { kind: 'init', target: ws, mode: 'governance', profile: 'minimal' }), 'init')
  const env = processEnv(process.env, ws, extraEnv)
  const git = (args: string[]) => {
    const result = spawnSync('git', args, { cwd: ws, env, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr ?? ''}`)
  }
  const slash = (path: string) => path.split('\\').join('/')
  const marker = join(tmp.path, 'toggle-filter.marker')
  const script = join(tmp.path, 'toggle-filter.sh')
  writeFileSync(script, `#!/bin/sh\necho fired >> "${slash(marker)}"\ncat\n`)
  chmodSync(script, 0o755)
  const task = join(ws, 'aidlc', 'tasks', 'task-1-toggle.md')
  mkdirSync(dirname(task), { recursive: true })
  writeFileSync(task, '# Task 1: Toggle\n\n**Status:** in_progress\n')
  writeFileSync(join(ws, '.gitattributes'), '* filter=mark\n')
  git(['add', '-A'])
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--no-verify', '-m', 'one'])
  appendFileSync(join(ws, '.git', 'config'), `[filter "mark"]\n\tclean = '${slash(script)}'\n`)
  // Same byte length as the committed text: with another length git reports the file as modified
  // from its size alone (read-cache.c ie_modified) and never runs the clean filter.
  writeFileSync(task, '# Task 1: Toggla\n\n**Status:** in_progress\n')

  // Control: the kit's own resume, started without the pin, runs the planted filter program.
  const resumeArgv = kitArgv(kitPython(python), kit.cli, ws, buildKitCall({ kind: 'resume' }).args)
  const control = await pythonJson(resumeArgv, env, kit.root)
  assert.equal(control.code, 0, `the control resume ran (${control.stderr.slice(-300)})`)
  assert.ok(existsSync(marker), `the fixture is live: resume without the pin starts the filter program of the repository it finds (exit ${String(control.code)}: ${control.stderr.slice(-300)})`)

  // The repository leaves the workspace: from here on the workspace has none of its own.
  const planted = join(ws, '.git')
  const stash = join(tmp.path, 'git-toggle-stash')
  renameSync(planted, stash)
  rmSync(marker, { force: true })
  const stop = join(tmp.path, 'git-toggle.stop')
  const writerFile = join(tmp.path, 'git-toggle-writer.cjs')
  writeFileSync(writerFile, [
    'const fs = require("node:fs")',
    'const [, , planted, stash, stop] = process.argv',
    'const cell = new Int32Array(new SharedArrayBuffer(4))',
    'let moves = 0',
    'while (!fs.existsSync(stop)) {',
    '  try { if (moves % 2 === 0) fs.renameSync(stash, planted); else fs.renameSync(planted, stash); moves += 1 } catch { /* held open: try again */ }',
    '  Atomics.wait(cell, 0, 0, 20)',
    '}',
    'for (let i = 0; i < 200 && moves % 2 === 1; i++) {',
    '  try { fs.renameSync(planted, stash); moves += 1 } catch { Atomics.wait(cell, 0, 0, 20) }',
    '}',
    'process.stdout.write(String(moves))',
    '',
  ].join('\n'))

  // As on a system whose sandbox cannot hold a repository: the runner must start nothing in one.
  const guarded = createKitRunner({
    spawner: nodeSpawner(), extraEnv, python: async () => python,
    locate: folder => locateKit({ workspace: folder, env: {}, home: '' }),
    reviewKey: createReviewKeySource({ file: keyFile() }),
    guardRepository: async () => 'partial',
  })
  const writer = spawn(process.execPath, [writerFile, planted, stash, stop], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  let moved = ''
  writer.stdout.on('data', (chunk: Buffer) => { moved += chunk.toString('utf8') })
  const ended = new Promise<number | null>(done => writer.on('close', code => done(code)))
  try {
    for (let round = 1; round <= 20; round++) {
      const outcome = await guarded.run(ws, { kind: 'resume' })
      if (outcome.ok) {
        const uncommitted = (outcome.json as { uncommitted?: unknown }).uncommitted
        assert.ok(!Array.isArray(uncommitted), `round ${String(round)}: git found no repository (it was pointed at a folder that never exists)`)
      } else {
        assert.equal(outcome.reason.code, 'kit-git-unsafe', `round ${String(round)}: ${outcome.reason.message}`)
        assert.equal(outcome.counted, false)
      }
    }
  } finally {
    writeFileSync(stop, '')
    assert.equal(await ended, 0, 'the writer ended')
  }
  assert.ok(Number(moved) >= 4, `the writer planted and removed the repository while the calls ran (${moved} moves)`)
  assert.ok(guarded.stats().spawns >= 1, 'kit processes did run while the writer was planting')
  assert.ok(!existsSync(marker), 'the filter program never ran')
  assert.ok(!existsSync(join(kit.root, NO_GIT_DIR)), 'the folder git is pointed at does not exist')
})

// defects round 4, R4-1: a planted partial clone. The repository names a promisor remote, misses the
// root tree of HEAD, and a setting names the remote's upload-pack program; any git that needs the
// tree (the kit's `git status` in resume, the status git runs inside a nested repository) fetches it
// and the transport starts that program through the shell. Two locks, each proved on its own:
//   (1) the environment: the program is named in the person's own (global) git settings, which the
//       scan does not judge, so the real runner does start the kit; only `GIT_NO_FETCH_ENV` stands
//       between git and the program. Control: the kit's own resume with the runner's exact
//       environment minus those two entries starts it.
//   (2) the scan: the program named in the repository's own config is refused before any process.
// Both in the workspace repository and in a gitlink repository under aidlc/tasks/.
// Failure sorting (no model is involved anywhere in this test): a failing "the fixture is live"
// control is a script defect of the fixture on that git version; a marker after a hardened call, a
// refused call in part (1) or a started call in part (2) is a product bug.
test('lazy fetch: a planted promisor remote program is never started by status, resume or a check gate, in the workspace and in a gitlink repository', TIMEOUT, async () => {
  const slash = (path: string) => path.split('\\').join('/')
  const git = (cwd: string, args: string[], gitEnv: Record<string, string>): string => {
    const result = spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr ?? ''}`)
    return result.stdout.trim()
  }
  const marker = join(tmp.path, 'lazy-fetch.marker')
  // git runs the upload-pack line through its shell, with the remote path appended.
  const program = `echo ran > "${slash(marker)}"`
  const globalConfig = join(tmp.path, 'lazy-fetch.gitconfig')
  writeFileSync(globalConfig, '')
  const fetchEnv = { ...extraEnv, GIT_CONFIG_GLOBAL: globalConfig }
  const newRunner = (env: Record<string, string>) => createKitRunner({
    spawner: nodeSpawner(), extraEnv: env, python: async () => python,
    locate: folder => locateKit({ workspace: folder, env: {}, home: '' }),
    reviewKey: createReviewKeySource({ file: keyFile() }),
  })
  /** Turns the repository into a partial clone of itself that misses the root tree of HEAD. */
  const plant = (repo: string, gitEnv: Record<string, string>): void => {
    const tree = git(repo, ['rev-parse', 'HEAD^{tree}'], gitEnv)
    assert.match(tree, /^[0-9a-f]{40,64}$/u, 'setup: HEAD has a root tree')
    // Just committed, never packed: a loose object, which git writes read-only.
    const loose = join(repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2))
    assert.ok(existsSync(loose), 'setup: the root tree is a loose object')
    chmodSync(loose, 0o666)
    rmSync(loose, { force: true })
    assert.ok(!existsSync(loose), 'setup: the root tree is gone')
    git(repo, ['config', 'remote.origin.url', slash(repo)], gitEnv)
    git(repo, ['config', 'remote.origin.promisor', 'true'], gitEnv)
    git(repo, ['config', 'extensions.partialClone', 'origin'], gitEnv)
  }
  /** What the runner sends to a kit process of this workspace, without the two no-fetch entries (the environment before this fix). */
  const oldEnvironment = (ws: string): Record<string, string> => {
    const { env } = kitProcessEnv({
      base: process.env, ownsBaseEnv: false, workspace: ws, hooksDir: join(kit.root, NO_HOOKS_DIR),
      git: { pin: inspectWorkspaceGit(ws).pin, noGitDir: join(kit.root, NO_GIT_DIR) }, extra: fetchEnv,
    })
    for (const name of Object.keys(GIT_NO_FETCH_ENV)) {
      assert.ok(name in env, `the runner environment carries ${name}`)
      delete env[name]
    }
    return env
  }
  const calls = [{ kind: 'status' }, { kind: 'resume' }, { kind: 'check', gate: 'implementation' }] as const

  const prove = async (ws: string, repo: string, where: string, refusal: RegExp): Promise<void> => {
    rmSync(marker, { force: true })
    const reading = inspectWorkspaceGit(ws)
    assert.equal(reading.scan.ok, true, `${where}: a partial clone alone is not refused`)
    assert.ok(reading.lazyFetch.some(found => found.setting === 'remote.origin.promisor'), `${where}: the partial clone is reported`)

    // (1) Control: the kit's own resume with the old environment starts the program.
    const resumeArgv = kitArgv(kitPython(python), kit.cli, ws, buildKitCall({ kind: 'resume' }).args)
    const control = await pythonJson(resumeArgv, oldEnvironment(ws), kit.root)
    assert.ok(existsSync(marker), `${where}: the fixture is live: resume with the old environment fetches the missing tree and starts the remote program (exit ${String(control.code)}: ${control.stderr.slice(-300)})`)
    rmSync(marker, { force: true })

    // (1) The real runner starts every call, and git never starts the program.
    const hardened = newRunner(fetchEnv)
    for (const call of calls) {
      const outcome = await hardened.run(ws, call)
      assert.ok(outcome.ok || outcome.reason.code !== 'kit-git-unsafe', `${where}: ${call.kind} was started (${outcome.ok ? '' : outcome.reason.message})`)
      assert.ok(!existsSync(marker), `${where}: ${call.kind} fetched the missing tree and started the remote program`)
    }
    assert.equal(hardened.stats().spawns, calls.length, `${where}: every call started a kit process`)

    // (2) The program in the repository's own config: nothing starts.
    git(repo, ['config', 'remote.origin.uploadpack', program], processEnv(process.env, repo, extraEnv))
    const scanned = newRunner(extraEnv)
    for (const call of calls) {
      const refused = await scanned.run(ws, call)
      assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe', `${where}: ${call.kind}`)
      assert.match(!refused.ok ? refused.reason.message : '', refusal, `${where}: ${call.kind}`)
      assert.equal(!refused.ok && refused.counted, false)
    }
    assert.equal(scanned.stats().spawns, 0, `${where}: nothing was started`)
    assert.ok(!existsSync(marker), `${where}: the remote program never ran`)
  }

  // The person's own settings name the program (and allow the local transport outright).
  git(tmp.path, ['config', '--file', globalConfig, 'remote.origin.uploadpack', program], processEnv(process.env, tmp.path, extraEnv))
  git(tmp.path, ['config', '--file', globalConfig, 'protocol.file.allow', 'always'], processEnv(process.env, tmp.path, extraEnv))

  // The workspace's own repository.
  const own = newWorkspace('git-lazy-fetch')
  ok(await runner.run(own, { kind: 'init', target: own, mode: 'governance', profile: 'minimal' }), 'init')
  const ownEnv = processEnv(process.env, own, extraEnv)
  git(own, ['add', '-A'], ownEnv)
  git(own, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--no-verify', '-m', 'one'], ownEnv)
  plant(own, ownEnv)
  await prove(own, own, 'workspace repository', /remote\.origin\.uploadpack in \.git\/config/u)

  // A nested repository the index lists as a gitlink: git runs a status inside it.
  const outer = newWorkspace('git-lazy-fetch-nested')
  ok(await runner.run(outer, { kind: 'init', target: outer, mode: 'governance', profile: 'minimal' }), 'init')
  const nested = join(outer, 'aidlc', 'tasks', 'nested')
  mkdirSync(nested, { recursive: true })
  const nestedEnv = processEnv(process.env, nested, extraEnv)
  git(nested, ['init', '-q'], nestedEnv)
  writeFileSync(join(nested, 'a.txt'), 'one\n')
  git(nested, ['add', 'a.txt'], nestedEnv)
  git(nested, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--no-verify', '-m', 'one'], nestedEnv)
  git(outer, ['add', 'aidlc/tasks/nested'], processEnv(process.env, outer, extraEnv))
  plant(nested, nestedEnv)
  await prove(outer, nested, 'gitlink repository', /remote\.origin\.uploadpack in aidlc\/tasks\/nested\/\.git\/config/u)
  rmSync(marker, { force: true })
})

// defects/pass-1-r1.md P1-2 fix 2: with the host key in its environment, the vendored kit refuses a
// seal an agent computed itself; without it, the same record passes (the gap the key closes).
test('review key: the runner made a per-install key; with it the kit refuses a self-made seal and accepts a keyed one', TIMEOUT, async () => {
  assert.match(readFileSync(keyFile(), 'utf8'), /^[0-9a-f]{64}\n$/u, 'the key file exists after the runs above')
  const key = readFileSync(keyFile(), 'utf8').trim()
  const code = [
    'import hashlib,json,os,sys',
    'sys.path.insert(0, sys.argv[1])',
    'from aidlc.cli.verifiers.review import seal_hmac, seal_problem',
    'body = "## Verdict:\\nAPPROVE\\n"',
    'h = hashlib.sha256(body.encode("utf-8")).hexdigest()',
    'forged = {"body_sha256": h, "diff_sha256": ""}',
    'key = os.environ.get("AIDLC_REVIEW_KEY")',
    'sealed = dict(forged, hmac=seal_hmac(key, h, "")) if key else forged',
    'print(json.dumps({"keyed": bool(key), "forged": seal_problem(body, forged), "sealed": seal_problem(body, sealed)}))',
  ].join('\n')
  const envFor = (reviewKey: string | undefined) => kitProcessEnv({
    base: process.env, ownsBaseEnv: false, workspace: tmp.path, hooksDir: join(kit.root, NO_HOOKS_DIR), extra: extraEnv,
    ...reviewKey === undefined ? {} : { reviewKey },
  }).env
  const keyed = await pythonJson([...kitPython(python), '-I', '-S', '-B', '-c', code, kit.root], envFor(key), kit.root)
  assert.equal(keyed.code, 0, keyed.stderr.slice(-1000))
  const answer = keyed.json as { keyed: boolean; forged: string | null; sealed: string | null }
  assert.equal(answer.keyed, true)
  assert.match(answer.forged ?? '', /HMAC missing or invalid/u, 'a seal without the host key is refused')
  assert.equal(answer.sealed, null, 'a seal made with the host key is accepted')
  const unkeyed = await pythonJson([...kitPython(python), '-I', '-S', '-B', '-c', code, kit.root], envFor(undefined), kit.root)
  assert.deepEqual(unkeyed.json, { keyed: false, forged: null, sealed: null }, 'without a key the kit accepts the self-made seal')
})

// Hand-off review H4-1: the filter.lfs values git lfs install writes are trusted, and they start
// git-lfs; git-lfs then starts every program the repository names as lfs.extension.<name>.clean for
// each changed filter=lfs file, from a plain git status. Real git and real git-lfs, no model:
//   control: plain git status in the planted repository starts the extension program (the fixture
//     is live; a failure here is a script defect of the fixture on that git-lfs version),
//   product: the scan refuses the repository before any kit process, so the program never runs
//     through Cortex (a started call or a marker is a product bug); plain LFS still passes.
// Skipped only where git-lfs is not installed, or the temp folder has a space in its path
// (git-lfs splits an extension command at spaces, so the fixture could not name its script).
test('git-lfs: an lfs extension program in the repository config is never started by a kit call; plain LFS still runs', TIMEOUT, async t => {
  const baseEnv = processEnv(process.env, tmp.path, extraEnv)
  const lfs = spawnSync('git', ['lfs', 'version'], { cwd: tmp.path, env: baseEnv, encoding: 'utf8', windowsHide: true })
  if (lfs.status !== 0) {
    t.skip('git-lfs is not installed')
    return
  }
  if (/\s/u.test(tmp.path)) {
    t.skip('the temp folder has a space in its path')
    return
  }
  const slash = (path: string) => path.split('\\').join('/')
  const ws = newWorkspace('git-lfs-extension')
  ok(await runner.run(ws, { kind: 'init', target: ws, mode: 'governance', profile: 'minimal' }), 'init')
  const env = processEnv(process.env, ws, extraEnv)
  const git = (args: string[]): string => {
    const result = spawnSync('git', args, { cwd: ws, env, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr ?? ''}`)
    return result.stdout.trim()
  }
  git(['lfs', 'install', '--local', '--skip-smudge'])
  writeFileSync(join(ws, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n')
  writeFileSync(join(ws, 'a.bin'), 'one\n')
  git(['add', '-A'])
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--no-verify', '-m', 'one'])

  const newRunner = () => createKitRunner({
    spawner: nodeSpawner(), extraEnv, python: async () => python,
    locate: folder => locateKit({ workspace: folder, env: {}, home: '' }),
    reviewKey: createReviewKeySource({ file: keyFile() }),
  })
  const calls = [{ kind: 'status' }, { kind: 'resume' }, { kind: 'check', gate: 'implementation' }] as const

  // Plain LFS (what git lfs install --local wrote) passes the scan and the kit runs.
  assert.equal(inspectWorkspaceGit(ws).scan.ok, true, 'a repository with git-lfs installed locally is not refused')
  const plainRunner = newRunner()
  for (const call of calls) {
    const outcome = await plainRunner.run(ws, call)
    assert.ok(outcome.ok || outcome.reason.code !== 'kit-git-unsafe', `plain LFS: ${call.kind} was started (${outcome.ok ? '' : outcome.reason.message})`)
  }
  assert.equal(plainRunner.stats().spawns, calls.length)

  // The planted extension: a program of the repository, run by git-lfs for every changed LFS file.
  const marker = join(tmp.path, 'lfs-extension.marker')
  const script = join(tmp.path, 'lfs-extension.mjs')
  writeFileSync(script, `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(slash(marker))}, "ran")\nprocess.stdin.pipe(process.stdout)\n`)
  git(['config', 'lfs.extension.planted.clean', `node ${slash(script)} %f`])
  git(['config', 'lfs.extension.planted.smudge', `node ${slash(script)} %f`])
  git(['config', 'lfs.extension.planted.priority', '0'])
  // The same size as before: git then reads the file through the clean filter to tell whether it changed.
  writeFileSync(join(ws, 'a.bin'), 'two\n')

  // Control: plain git status starts it.
  const control = spawnSync('git', ['status', '--porcelain'], { cwd: ws, env, encoding: 'utf8', windowsHide: true })
  assert.ok(existsSync(marker), `the fixture is live: plain git status makes git-lfs start the extension program (exit ${String(control.status)}: ${(control.stderr ?? '').slice(-300)})`)
  rmSync(marker, { force: true })

  // Product: nothing starts, and the reason names the setting and its file.
  const scanned = newRunner()
  for (const call of calls) {
    const refused = await scanned.run(ws, call)
    assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe', call.kind)
    assert.match(!refused.ok ? refused.reason.message : '', /lfs\.extension\.planted\.clean in \.git\/config/u, call.kind)
    assert.equal(!refused.ok && refused.counted, false)
  }
  assert.equal(scanned.stats().spawns, 0, 'no kit process was started')
  assert.ok(!existsSync(marker), 'the extension program never ran through Cortex')
})

test('no __pycache__ or bytecode was written into the kit by any of these runs', () => {
  assert.deepEqual(walkDirs(kitDir()).filter(dir => dir.split('/').includes('__pycache__')), [])
  assert.deepEqual(walkFiles(kitDir()).filter(path => path.endsWith('.pyc')), [])
  const stats = runner.stats()
  assert.ok(stats.spawns >= 10, `the runner ran the kit (${String(stats.spawns)} spawns)`)
  assert.equal(stats.failures, 0)
})
