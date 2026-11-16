// Kit lookup order (MASTER-PLAN A.6): setting, env, bundled in both layouts with the app.asar
// rewrite, legacy folders only when the bundled copy is missing or unreadable, inside-workspace refusal.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  bundledKitRoot, isInsideFolder, legacyKitFolders, locateKit, missingKitMarkers, snapshotKitSource, unpackedPath, whyNoKit,
} from '../../src/kit/index.js'
import type { KitFound, KitLocation } from '../../src/kit/index.js'
import { kitDir, kitFiles, memFs, tempDir } from './helpers.js'

const R = resolve(sep, 'fake-root')
const CORTEX = join(R, 'work', 'cortex')
const PKG = join(CORTEX, 'integrations', 'aidlc')
const MODULE = join(PKG, 'lib', 'host.js')
const BUNDLED = join(PKG, 'kit')
const SIBLING = join(R, 'work', 'aidlc')
const HOME = join(R, 'home', 'me')
const CORTEX_HOME = join(R, 'cortex-home')
const WORKSPACE = join(R, 'projects', 'app')

const ok = (location: KitLocation): KitFound => {
  assert.equal(location.ok, true, location.ok ? '' : `${location.reason.code}: ${location.reason.message}`)
  return location as KitFound
}

test('unpackedPath rewrites only whole app.asar segments and is idempotent', () => {
  const p = join(R, 'resources', 'app.asar', 'cortex', 'x')
  assert.equal(unpackedPath(p), join(R, 'resources', 'app.asar.unpacked', 'cortex', 'x'))
  assert.equal(unpackedPath(unpackedPath(p)), unpackedPath(p))
  assert.equal(unpackedPath(join(R, 'myapp.asar', 'x')), join(R, 'myapp.asar', 'x'))
  assert.equal(unpackedPath(join(R, 'app.asarx', 'x')), join(R, 'app.asarx', 'x'))
  assert.equal(unpackedPath('/r/app.asar'), '/r/app.asar.unpacked')
  assert.equal(unpackedPath('C:\\r\\app.asar\\k'), 'C:\\r\\app.asar.unpacked\\k')
})

test('1. the kitPath setting wins over AIDLC_KIT and the bundled kit', () => {
  const custom = join(R, 'custom-kit')
  const fs = memFs({ ...kitFiles(custom, '9.1.0'), ...kitFiles(join(R, 'env-kit')), ...kitFiles(BUNDLED) })
  const found = ok(locateKit({ setting: custom, env: { AIDLC_KIT: join(R, 'env-kit') }, moduleUrl: MODULE, fs, home: HOME, workspace: WORKSPACE }))
  assert.equal(found.source, 'setting')
  assert.equal(found.root, custom)
  assert.equal(found.cli, join(custom, 'aidlc', 'cli'))
  assert.equal(found.version, '9.1.0')
})

test('2. AIDLC_KIT is used when the setting is empty', () => {
  const envKit = join(R, 'env-kit')
  const fs = memFs({ ...kitFiles(envKit), ...kitFiles(BUNDLED) })
  const found = ok(locateKit({ setting: '  ', env: { AIDLC_KIT: ` ${envKit} ` }, moduleUrl: MODULE, fs, home: HOME }))
  assert.equal(found.source, 'env')
  assert.equal(found.root, envKit)
})

test('a configured path is final: relative, missing or inside the workspace is refused without a fallback', () => {
  const fs = memFs({ ...kitFiles(BUNDLED), ...kitFiles(SIBLING), ...kitFiles(join(WORKSPACE, 'vendor', 'kit')) })
  const relative = locateKit({ setting: 'kit', moduleUrl: MODULE, fs, env: {}, home: HOME })
  assert.equal(relative.ok, false)
  assert.equal(!relative.ok && relative.reason.code, 'kit-path-relative')
  const missing = locateKit({ setting: join(R, 'nowhere'), moduleUrl: MODULE, fs, env: {}, home: HOME })
  assert.equal(!missing.ok && missing.reason.code, 'kit-missing')
  assert.equal(!missing.ok && missing.source, 'setting')
  const envMissing = locateKit({ env: { AIDLC_KIT: join(R, 'nowhere') }, moduleUrl: MODULE, fs, home: HOME })
  assert.equal(!envMissing.ok && envMissing.source, 'env')
  const inside = locateKit({ setting: join(WORKSPACE, 'vendor', 'kit'), workspace: WORKSPACE, moduleUrl: MODULE, fs, env: {}, home: HOME })
  assert.equal(!inside.ok && inside.reason.code, 'kit-inside-workspace')
})

test("a configured folder that is not a kit says where the path came from and what is wrong, in one sentence", () => {
  const empty = join(R, 'kits', 'empty')
  const partial = join(R, 'kits', 'partial')
  const noInner = join(R, 'kits', 'other')
  const inner = join(R, 'kits', 'real', 'aidlc')
  const file = join(R, 'kits', 'a-file.txt')
  const fs = memFs({
    ...kitFiles(BUNDLED),
    [join(partial, 'aidlc', 'cli', '__main__.py')]: '',
    [join(partial, 'aidlc', 'adapters', 'generic', 'AI_AGENT.md')]: '',
    [join(noInner, 'README.md')]: '',
    ...kitFiles(join(R, 'kits', 'real')),
    [file]: 'text',
  }, [empty])
  const message = (setting: string, env: Record<string, string> = {}): string => {
    const location = locateKit(setting === '' ? { moduleUrl: MODULE, fs, env, home: HOME } : { setting, moduleUrl: MODULE, fs, env, home: HOME })
    assert.equal(location.ok, false)
    return location.ok ? '' : location.reason.message
  }
  assert.equal(message(empty), `No AIDLC kit at ${empty} (set in the "Kit folder" setting): the folder is empty.`)
  assert.equal(message('', { AIDLC_KIT: empty }), `No AIDLC kit at ${empty} (set by AIDLC_KIT): the folder is empty.`)
  assert.equal(message(join(R, 'nowhere')), `No AIDLC kit at ${join(R, 'nowhere')} (set in the "Kit folder" setting): the folder does not exist.`)
  assert.equal(message(partial), `No AIDLC kit at ${partial} (set in the "Kit folder" setting): missing aidlc/aidlc.config.toml and aidlc/templates.`)
  assert.equal(message(noInner), `No AIDLC kit at ${noInner} (set in the "Kit folder" setting): it has no aidlc folder.`)
  assert.equal(message(inner), `No AIDLC kit at ${inner} (set in the "Kit folder" setting): this is the inner aidlc folder of a kit; choose its parent, ${join(R, 'kits', 'real')}.`)
  assert.equal(message(file), `No AIDLC kit at ${file} (set in the "Kit folder" setting): it is a file or a folder that cannot be read.`)
  assert.equal(message('kit'), 'The "Kit folder" setting must be an absolute path, not kit.')
  assert.equal(message('', { AIDLC_KIT: 'kit' }), 'AIDLC_KIT must be an absolute path, not kit.')
  for (const text of [message(empty), message(partial), message('', { AIDLC_KIT: empty })]) {
    assert.doesNotMatch(text, /\(The /u, 'no capitalised setting label mid-sentence')
    assert.doesNotMatch(text, / or aidlc\/adapters is missing/u, 'the vague four-way list is gone')
    assert.equal(text.split('. ').length, 1, 'one sentence')
  }
})

test("whyNoKit lists every missing marker without a list view, and the real file system reports an empty folder", () => {
  const partial = join(R, 'kits', 'partial')
  const plain = memFs({ [join(partial, 'aidlc', 'templates', 'task.md')]: '' })
  delete (plain as { list?: unknown }).list
  assert.equal(whyNoKit(partial, plain), 'missing aidlc/cli/__main__.py, aidlc/aidlc.config.toml and aidlc/adapters')
  assert.deepEqual(missingKitMarkers(partial, plain), ['aidlc/cli/__main__.py', 'aidlc/aidlc.config.toml', 'aidlc/adapters'])
  const dir = tempDir('cortex-kit-empty-')
  try {
    assert.equal(whyNoKit(dir.path), 'the folder is empty')
    const missing = locateKit({ setting: dir.path, moduleUrl: MODULE, env: {}, home: HOME })
    assert.equal(!missing.ok && missing.reason.code, 'kit-missing')
    assert.match(!missing.ok ? missing.reason.message : '', /\(set in the "Kit folder" setting\): the folder is empty\.$/u)
  } finally {
    dir.remove()
  }
})

test('inside-workspace comparison ignores case on win32 only', () => {
  const upper = join(R, 'Projects', 'App')
  assert.equal(isInsideFolder(join(upper, 'kit'), join(R, 'projects', 'app'), 'win32'), true)
  assert.equal(isInsideFolder(join(upper, 'kit'), join(R, 'projects', 'app'), 'linux'), false)
  assert.equal(isInsideFolder(join(R, 'projects', 'app'), join(R, 'projects', 'app'), 'linux'), true)
  assert.equal(isInsideFolder(join(R, 'projects', 'app-2'), join(R, 'projects', 'app'), 'linux'), false)
  assert.equal(isInsideFolder(join(R, 'projects'), join(R, 'projects', 'app'), 'linux'), false)
})

test('3a. bundled kit, checkout layout: <cortex>/integrations/aidlc/lib -> ../kit, module given as a file URL', () => {
  const fs = memFs({ ...kitFiles(BUNDLED, '0.2.0'), ...kitFiles(SIBLING) })
  const found = ok(locateKit({ moduleUrl: pathToFileURL(MODULE).href, fs, env: {}, home: HOME, workspace: WORKSPACE }))
  assert.equal(found.source, 'bundled')
  assert.equal(found.root, BUNDLED)
  assert.equal(found.version, '0.2.0')
  assert.equal(found.warning, null)
})

test('3b. bundled kit, packed layout: app.asar becomes app.asar.unpacked for root and cli', () => {
  const resources = join(R, 'Cortex', 'resources')
  const packedModule = join(resources, 'app.asar', 'cortex', 'node_modules', '@cortex', 'aidlc', 'lib', 'host.js')
  const unpackedKit = join(resources, 'app.asar.unpacked', 'cortex', 'node_modules', '@cortex', 'aidlc', 'kit')
  const fs = memFs(kitFiles(unpackedKit))
  const found = ok(locateKit({ moduleUrl: packedModule, fs, env: {}, home: HOME }))
  assert.equal(found.source, 'bundled')
  assert.equal(found.root, unpackedKit)
  assert.equal(found.cli, join(unpackedKit, 'aidlc', 'cli'))
  for (const path of [found.root, found.cli]) assert.ok(!path.split(/[\\/]/u).includes('app.asar'), `${path} has no app.asar segment`)
  assert.ok(fs.checked.every(path => !path.split(/[\\/]/u).includes('app.asar')), 'no path inside the archive was probed')
})

test('3c. the bundled kit wins over the legacy folders when it is readable', () => {
  const fs = memFs({ ...kitFiles(BUNDLED), ...kitFiles(SIBLING), ...kitFiles(join(HOME, 'aidlc')) })
  assert.equal(ok(locateKit({ moduleUrl: MODULE, fs, env: {}, home: HOME })).source, 'bundled')
})

test('4. legacy folders, in order, only when the bundled kit is missing', () => {
  const both = memFs({ ...kitFiles(SIBLING, '0.1.5'), ...kitFiles(join(CORTEX_HOME, 'aidlc')), ...kitFiles(join(HOME, 'aidlc')) })
  const sibling = ok(locateKit({ moduleUrl: MODULE, fs: both, env: { CORTEX_HOME }, home: HOME }))
  assert.equal(sibling.source, 'legacy')
  assert.equal(sibling.root, SIBLING)
  assert.equal(sibling.version, '0.1.5')
  assert.equal(sibling.warning?.code, 'kit-bundled-missing')
  const homeOnly = memFs({ ...kitFiles(join(CORTEX_HOME, 'aidlc')), ...kitFiles(join(HOME, 'aidlc')) })
  assert.equal(ok(locateKit({ moduleUrl: MODULE, fs: homeOnly, env: { CORTEX_HOME }, home: HOME })).root, join(CORTEX_HOME, 'aidlc'))
  const userOnly = memFs(kitFiles(join(HOME, 'aidlc')))
  assert.equal(ok(locateKit({ moduleUrl: MODULE, fs: userOnly, env: { CORTEX_HOME }, home: HOME })).root, join(HOME, 'aidlc'))
  assert.deepEqual(legacyKitFolders(MODULE, { CORTEX_HOME }, HOME), [SIBLING, join(CORTEX_HOME, 'aidlc'), join(HOME, 'aidlc')])
})

test('4b. legacy folders also stand in when the bundled kit has no readable version', () => {
  const fs = memFs({ ...kitFiles(BUNDLED, null), ...kitFiles(SIBLING) })
  const found = ok(locateKit({ moduleUrl: MODULE, fs, env: {}, home: HOME }))
  assert.equal(found.source, 'legacy')
  assert.equal(found.warning?.code, 'kit-bundled-unreadable')
  assert.deepEqual(snapshotKitSource(found), { source: 'bundled', warning: found.warning })
})

test('the packed layout has no sibling-of-checkout folder', () => {
  const packedModule = join(R, 'res', 'app.asar', 'cortex', 'node_modules', '@cortex', 'aidlc', 'lib', 'host.js')
  assert.deepEqual(legacyKitFolders(packedModule, {}, HOME), [join(HOME, 'aidlc')])
})

test('a workspace that holds the Cortex checkout refuses the bundled kit and names the setting', () => {
  const fs = memFs({ ...kitFiles(BUNDLED), ...kitFiles(SIBLING) })
  const refused = locateKit({ moduleUrl: MODULE, fs, env: {}, home: HOME, workspace: CORTEX })
  assert.equal(refused.ok, false)
  assert.ok(!refused.ok)
  assert.equal(refused.reason.code, 'kit-inside-workspace')
  assert.equal(refused.source, 'bundled')
  assert.match(refused.reason.message, /kitPath/u)
  // The setting still works from there.
  const custom = join(R, 'kit-copy')
  const withSetting = memFs({ ...kitFiles(BUNDLED), ...kitFiles(custom) })
  assert.equal(ok(locateKit({ setting: custom, moduleUrl: MODULE, fs: withSetting, env: {}, home: HOME, workspace: CORTEX })).source, 'setting')
})

test('a legacy folder inside the workspace is skipped', () => {
  const workspaceHome = join(R, 'home', 'me')
  const fs = memFs({ ...kitFiles(join(workspaceHome, 'aidlc')) })
  const result = locateKit({ moduleUrl: MODULE, fs, env: {}, home: workspaceHome, workspace: workspaceHome })
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.reason.code, 'kit-not-found')
})

test('nothing found: kit-not-found with every place tried', () => {
  const result = locateKit({ moduleUrl: MODULE, fs: memFs({}), env: { CORTEX_HOME }, home: HOME })
  assert.ok(!result.ok)
  assert.equal(result.source, 'none')
  assert.equal(result.reason.code, 'kit-not-found')
  assert.deepEqual(result.tried, [SIBLING, join(CORTEX_HOME, 'aidlc'), join(HOME, 'aidlc')])
  assert.deepEqual(snapshotKitSource(result), { source: 'none', warning: result.reason })
})

test('a kit root needs every marker the kit itself checks', () => {
  const partial = kitFiles(BUNDLED)
  delete partial[join(BUNDLED, 'aidlc', 'adapters', 'generic', 'AI_AGENT.md')]
  assert.equal(bundledKitRoot(MODULE, memFs(partial)), null)
})

test("the default module location (this built suite) finds the package's own kit", () => {
  const found = ok(locateKit({ env: {}, home: '' }))
  assert.equal(found.source, 'bundled')
  assert.equal(found.root, kitDir())
})

// Hand-off review R3-3: a kit inside a folder the session's agents may write is a kit they can
// rewrite, wherever the path came from.
test('a kit inside an extra writable folder is refused: setting, AIDLC_KIT, bundled and legacy', () => {
  const shared = join(R, 'shared')
  const custom = join(shared, 'kits', 'aidlc-kit')
  const fs = memFs({ ...kitFiles(BUNDLED), ...kitFiles(SIBLING), ...kitFiles(custom) })
  const common = { moduleUrl: MODULE, fs, home: HOME, workspace: WORKSPACE }
  const bySetting = locateKit({ ...common, setting: custom, env: {}, writableRoots: [shared] })
  assert.ok(!bySetting.ok)
  assert.equal(bySetting.reason.code, 'kit-inside-workspace')
  assert.equal(bySetting.source, 'setting')
  assert.match(bySetting.reason.message, /inside a folder the agents of this workspace may write/u)
  assert.ok(bySetting.reason.message.includes(custom))
  const byEnv = locateKit({ ...common, env: { AIDLC_KIT: custom }, writableRoots: [shared] })
  assert.equal(!byEnv.ok && byEnv.reason.code, 'kit-inside-workspace')
  assert.equal(!byEnv.ok && byEnv.source, 'env')
  // Without the extra folder (or with an unrelated or empty one) the same kit is used.
  assert.equal(ok(locateKit({ ...common, setting: custom, env: {} })).root, custom)
  assert.equal(ok(locateKit({ ...common, setting: custom, env: {}, writableRoots: [join(R, 'share'), ''] })).root, custom)
  // The Cortex installation itself made writable: the bundled kit is refused and the sentence says so.
  const bundled = locateKit({ ...common, env: {}, writableRoots: [CORTEX] })
  assert.ok(!bundled.ok)
  assert.equal(bundled.reason.code, 'kit-inside-workspace')
  assert.equal(bundled.source, 'bundled')
  assert.match(bundled.reason.message, /extra writable folders/u)
  assert.match(bundled.reason.message, /kitPath/u)
  // A legacy folder inside a writable folder never stands in for a missing bundled kit.
  const legacyOnly = memFs({ ...kitFiles(SIBLING) })
  assert.equal(ok(locateKit({ moduleUrl: MODULE, fs: legacyOnly, home: HOME, env: {}, workspace: WORKSPACE })).source, 'legacy')
  const legacy = locateKit({ moduleUrl: MODULE, fs: legacyOnly, home: HOME, env: {}, workspace: WORKSPACE, writableRoots: [join(R, 'work')] })
  assert.equal(!legacy.ok && legacy.reason.code, 'kit-not-found')
})
