// Hand-off review round 3 (2026-11-15) of the host core: the kit a project .env cannot choose, the
// extra writable folders handed to the kit lookup, the review folder read anew per kit call, what
// a child agent is told while its task waits for a person, the kit code sets and the cut rule of
// guard reasons written once, the labels and confirm questions read from the pane copy, and the
// host reading of a patch (the waiver and scope tests of this round are in handoff-r2.test.ts).
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { gateLabel } from '../../src/contract/index.js'
import { confirmQuestions, MODE_LABELS, PRESET_LABELS } from '../../src/host/config.js'
import type { ConfigChange } from '../../src/host/config.js'
import { fileWrites, guardReasonLines, guardReasons } from '../../src/host/guards.js'
import { configPath } from '../../src/host/hub.js'
import { KIT_NOT_FOUND_CODES, KIT_REFUSED_CODES } from '../../src/host/internal.js'
import { applyPatchHunks, patchFiles } from '../../src/host/patch.js'
import { kitEnvIgnoredReason, trustedKitEnv } from '../../src/host/runtime.js'
import type { LaunchEnvironmentLike } from '../../src/host/runtime.js'
import { kitDownText, WAITING_FOR_PERSON, WAITING_FOR_PERSON_CHILD } from '../../src/host/tools.js'
import type { KitLocation, LocateOptions } from '../../src/kit/index.js'
import { MODE_NAME, PRESET_NAME, SETTINGS } from '../../src/pane/model/copy.js'
import { CONFIG_PATH } from '../../src/snapshot/index.js'
import { activeAgent, KIT, ROOT, setupHost } from './helpers.js'

type Layer = 'process' | 'user-env' | 'project-env'
/** A launch snapshot that holds AIDLC_KIT in the given layers (trust order: process, user-env, project-env). */
const snapshotOf = (layers: Partial<Record<Layer, string>>): LaunchEnvironmentLike => {
  const order: Layer[] = ['process', 'user-env', 'project-env']
  const getFrom = (name: string, sources: readonly string[]): { value: string; source: string; path?: string } | undefined => {
    if (name !== 'AIDLC_KIT') return undefined
    for (const source of order) {
      const value = layers[source]
      if (value !== undefined && sources.includes(source)) return { value, source, ...source === 'process' ? {} : { path: source === 'user-env' ? 'C:/home/.cortex/.env' : 'C:/work/invoices/.env' } }
    }
    return undefined
  }
  return { get: name => getFrom(name, order), getFrom }
}

// ---- R3-1: a project .env never chooses the kit ---------------------------------------------------------

test('R3-1: AIDLC_KIT counts from the process and the Cortex home .env only; a project .env is ignored with a warning', async () => {
  assert.deepEqual(trustedKitEnv(snapshotOf({ 'project-env': 'C:/tmp/k' }), { AIDLC_KIT: 'C:/tmp/k' }), { value: undefined, ignored: 'C:/work/invoices/.env' })
  assert.deepEqual(trustedKitEnv(snapshotOf({ process: 'C:/kits/a', 'project-env': 'C:/tmp/k' }), {}), { value: 'C:/kits/a', ignored: 'C:/work/invoices/.env' })
  assert.deepEqual(trustedKitEnv(snapshotOf({ 'user-env': 'C:/kits/b' }), {}), { value: 'C:/kits/b', ignored: null })
  assert.deepEqual(trustedKitEnv(snapshotOf({}), { AIDLC_KIT: 'C:/tmp/k' }), { value: undefined, ignored: null }, 'with a snapshot the process environment is not read')
  assert.deepEqual(trustedKitEnv(null, { AIDLC_KIT: 'C:/kits/c' }), { value: 'C:/kits/c', ignored: null }, 'no snapshot: the process environment')
  const reason = kitEnvIgnoredReason('C:/work/invoices/.env', 'C:/home/.cortex')
  assert.equal(reason.code, 'kit-env-ignored')
  assert.match(reason.message, /^AIDLC_KIT in C:\/work\/invoices\/\.env was ignored: a \.env file in the project folder cannot choose the kit Cortex runs\. Export AIDLC_KIT, put it in .+\.env, or set Kit folder on the AIDLC card in Plugins\.$/u)

  // Through the host: the lookup gets the trusted value only.
  const seen: LocateOptions[] = []
  const locateKit = (options: LocateOptions): KitLocation => {
    seen.push(options)
    const from = (options.env?.AIDLC_KIT ?? '').trim()
    return from === '' ? KIT : { ...KIT, root: from, cli: `${from}/aidlc/cli`, source: 'env' }
  }
  const hostWith = async (snapshot: LaunchEnvironmentLike | null): Promise<Awaited<ReturnType<typeof setupHost>>> => {
    const setup = await setupHost({ deps: { locate: undefined, locateKit } })
    if (snapshot !== null) setup.fake.ctx.launchEnvironment = snapshot
    return setup
  }
  const project = await hostWith(snapshotOf({ 'project-env': 'C:/tmp/k' }))
  const block = project.runtime.kitBlock(ROOT)
  assert.equal(block.source, 'bundled')
  assert.equal(block.warning?.code, 'kit-env-ignored')
  assert.equal(seen.at(-1)!.env?.AIDLC_KIT, undefined)
  project.clock.advance(11_000)
  project.runtime.kitBlock(ROOT)
  assert.ok(seen.length >= 2, 'looked up again after 10 s')
  assert.equal(project.fake.warnings.filter(line => line.includes('was ignored: a .env file in the project folder')).length, 1, 'logged once per start')
  for (const layer of ['process', 'user-env'] as const) {
    const trusted = await hostWith(snapshotOf({ [layer]: 'C:/kits/own' }))
    const own = trusted.runtime.kitBlock(ROOT)
    assert.equal(own.source, 'env', layer)
    assert.equal(own.warning, null, layer)
    assert.equal(seen.at(-1)!.env?.AIDLC_KIT, 'C:/kits/own', layer)
  }
  const before = process.env.AIDLC_KIT
  process.env.AIDLC_KIT = 'C:/kits/fallback'
  try {
    const bare = await hostWith(null)
    assert.equal(bare.runtime.kitBlock(ROOT).source, 'env')
    assert.equal(seen.at(-1)!.env?.AIDLC_KIT, 'C:/kits/fallback', 'no snapshot falls back to the process environment')
  } finally {
    if (before === undefined) delete process.env.AIDLC_KIT
    else process.env.AIDLC_KIT = before
  }
})

// ---- R3-3: the extra writable folders reach the kit lookup ------------------------------------------------

test('R3-3: the kit lookup gets the folders the agents of the workspace may write', async () => {
  const extra = process.platform === 'win32' ? 'C:\\shared\\out' : '/shared/out'
  const seen: LocateOptions[] = []
  const setup = await setupHost({
    deps: {
      locate: undefined, locateKit: (options) => { seen.push(options); return KIT },
      sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', additionalWritableRoots: [extra] }) },
    },
  })
  setup.runtime.kitBlock(ROOT)
  assert.equal(seen.at(-1)!.workspace, ROOT)
  assert.deepEqual(seen.at(-1)!.writableRoots, [resolve(extra)])
})

// ---- R3-6: the review folder of a kit call is never an old value -------------------------------------------

test('R3-6: the review folder handed to the kit runner follows a config change at once, with no watcher event', async () => {
  const setup = await setupHost()
  await activeAgent(setup)
  const config = `${ROOT}/aidlc/aidlc.config.toml`
  const text = (await setup.fs.readText(config))!
  assert.deepEqual(await setup.runtime.reviewsDirs(ROOT), [resolve(ROOT, 'aidlc/reviews')])
  // A script moves the folder right before the click; the guards keep their value for 10 s ...
  const outside = process.platform === 'win32' ? 'C:/outside/reviews' : '/outside/reviews'
  setup.fs.write(config, /^reviews\s*=/mu.test(text) ? text.replace(/^reviews\s*=.*$/mu, `reviews = "${outside}"`) : text.replace('[paths]', `[paths]\nreviews = "${outside}"`))
  assert.deepEqual(await setup.runtime.reviewsDirs(ROOT), [resolve(ROOT, 'aidlc/reviews')])
  // ... the kit call does not: it is checked against the folder the kit will write to.
  assert.equal(await setup.runtime.reviewsFolder(ROOT), resolve(outside))
  assert.deepEqual(await setup.runtime.reviewsDirs(ROOT), [resolve(outside)], 'and the guards have the new value too')
})

// ---- R3-03: what a child agent is told while a task waits for a person -------------------------------------

test('R3-03: a core tool tells a child agent to stop and report, never to go on with other tasks; the root keeps its text', async () => {
  const setup = await setupHost()
  const root = await activeAgent(setup)
  const developer = setup.fake.makeAgent('dev-1', { parentSession: 's1', origin: 'subagent' })
  await setup.runtime.agentCreated(developer, 'subagent')
  assert.equal(WAITING_FOR_PERSON_CHILD, 'A task waits for an approval by a person, who is asked in the AIDLC pane now. If it is the task you were given, stop work on it and end with a short report that says so. Do not ask about the approval, do not run or show review commands, do not change the scope or the settings and do not start another task.')
  const ofChild = await developer.tools.get('aidlc_resume')!.execute({})
  assert.equal((JSON.parse(ofChild) as { waiting_for_person?: string }).waiting_for_person, WAITING_FOR_PERSON_CHILD)
  assert.doesNotMatch(ofChild, /Go on with/u)
  const ofRoot = JSON.parse(await root.tools.get('aidlc_resume')!.execute({})) as { waiting_for_person?: string }
  assert.equal(ofRoot.waiting_for_person, WAITING_FOR_PERSON)
  assert.match(WAITING_FOR_PERSON, /Go on with other tasks/u)
})

// ---- R3-04, R3-6 (host), R3-07, R3-13, R3-16: one copy of each fact -----------------------------------------

test('R3-04 / R3-6 / R3-07: mode and preset names, the confirm questions and the config path are read from their one definition', () => {
  assert.equal(MODE_LABELS, MODE_NAME)
  assert.deepEqual(PRESET_LABELS, { light: PRESET_NAME.minimal, balanced: PRESET_NAME.standard, strict: PRESET_NAME.full })
  const changes = [
    { key: 'gates.validation', from: 'hard', to: 'off' },
    { key: 'human_required_gates', from: ['design', 'integration'], to: ['design'] },
    { key: 'design_precondition', from: 'record', to: 'off' },
  ] as unknown as ConfigChange[]
  assert.deepEqual(confirmQuestions(changes), [SETTINGS.confirm.gateOff(gateLabel('validation')), SETTINGS.confirm.signoffOff(gateLabel('integration')), SETTINGS.confirm.designOff])
  assert.equal(configPath(ROOT), resolve(ROOT, CONFIG_PATH))
})

test('R3-13: a kit inside the workspace is not found, a Python inside it cannot run, and the tool answer says which', () => {
  assert.equal(KIT_NOT_FOUND_CODES.has('kit-inside-workspace'), true)
  assert.equal(KIT_REFUSED_CODES.has('kit-inside-workspace'), false)
  for (const code of KIT_REFUSED_CODES) assert.equal(KIT_NOT_FOUND_CODES.has(code), false, code)
  assert.match(kitDownText('python-inside-workspace'), /\(it cannot run in this workspace\)/u)
  assert.match(kitDownText('kit-git-unsafe'), /\(it cannot run in this workspace\)/u)
  assert.match(kitDownText('kit-inside-workspace'), /\(it was not found\)/u)
  assert.match(kitDownText('python-missing'), /\(Python for it is missing\)/u)
})

test('R3-16: the reason lines of a kit guard denial are cut by one rule, as lines and as bullets', () => {
  const kitText = 'blocking push:\n- [integration] G-MRG is hard and the review is missing, run python aidlc/cli review run --task 4\n- [integration] second reason\nno bullet\n'
  const lines = guardReasonLines(kitText)
  assert.equal(lines.length, 2)
  assert.doesNotMatch(lines.join('\n'), /review run/u)
  assert.match(lines[0]!, /\(a step for a person\)$/u)
  assert.equal(guardReasons(kitText), `\n${lines.map(line => `- ${line}`).join('\n')}`)
  assert.deepEqual(guardReasonLines('nothing listed'), [])
  assert.equal(guardReasons('nothing listed'), '')
})

// ---- the host reading of a patch (R3-01, R3-02) ---------------------------------------------------------------

test('a patch is read and applied as the tool does it; where the tool refuses, the host has no result', () => {
  const file = 'one\ntwo\nthree\n'
  const patch = (...body: string[]): string => ['*** Begin Patch', ...body, '*** End Patch'].join('\n')
  const update = patchFiles(patch('*** Update File: a.md', '@@', ' one', '-two', '+2', '@@ three', '+four'))
  assert.ok(update !== null && update.length === 1 && update[0]!.kind === 'update')
  assert.equal(applyPatchHunks(file, update[0]!.hunks), 'one\n2\nthree\nfour\n')
  assert.equal(applyPatchHunks('one\r\ntwo  \r\nthree\r\n', update[0]!.hunks), 'one\n2\nthree\nfour\n', 'line ends and trailing blanks as the tool matches them')
  assert.equal(applyPatchHunks('one\nthree\n', update[0]!.hunks), null, 'a hunk the file does not hold')
  // A line that looks like a file header inside an update is a hunk line for the tool, so for the host.
  const inner = patchFiles(patch('*** Update File: a.md', '@@', ' *** Update File: b.md', '-two', '+2'))
  assert.ok(inner !== null && inner.length === 1)
  assert.deepEqual(patchFiles(patch('*** Add File: n.md', '+x', '*** Delete File: old.md', '*** Update File: a.md', '*** Move to: b.md', '@@', '-one', '+1')), [
    { kind: 'add', path: 'n.md', content: 'x\n' },
    { kind: 'delete', path: 'old.md' },
    { kind: 'update', path: 'a.md', moveTo: 'b.md', hunks: [{ oldLines: ['one'], newLines: ['1'], isEndOfFile: false }] },
  ])
  assert.equal(patchFiles('no frame'), null)
  assert.equal(patchFiles(patch('*** Update File: a.md')), null, 'an update without a hunk')
  assert.equal(patchFiles(patch('*** Update File: a.md', '@@', 'no prefix')), null)
  // `fileWrites`: an edit gives its first place and every place; a patch that names a file twice is not applied.
  const edit = fileWrites('edit', { file_path: 'C:/w/a.md', old_string: 'o', new_string: '0' }, 'C:/w')[0]!
  assert.deepEqual(edit.results('one two'), ['0ne two', '0ne tw0'])
  assert.equal(edit.results('xyz'), null)
  assert.equal(edit.results(null), null)
  const twice = fileWrites('apply_patch', { input: patch('*** Update File: a.md', '@@', '-one', '+1', '*** Update File: a.md', '@@', '-two', '+2') }, 'C:/w')
  assert.ok(twice.length === 2 && twice.every(write => write.results(file) === null))
  const moved = fileWrites('apply_patch', { input: patch('*** Update File: a.md', '*** Move to: b.md', '@@', '-one', '+1') }, 'C:/w')[0]!
  assert.equal(moved.source, resolve('C:/w', 'a.md'))
  assert.equal(moved.path, resolve('C:/w', 'b.md'))
  assert.deepEqual(moved.results(file), ['1\ntwo\nthree\n'])
})
