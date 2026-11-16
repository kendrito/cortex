// The review-record key (defects/pass-1-r1.md P1-2 fix 2): one per installation, made once, never
// rewritten, never taken from the environment, and a damaged or unreadable key runs nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { REVIEW_KEY_VAR, cortexHome, cortexHomeConfigured, createReviewKeySource, kitProcessEnv, legacyKitFolders, loadReviewKey, nodeReviewKeyFs, reviewKeyFile } from '../../src/kit/index.js'
import type { ReviewKeyFs } from '../../src/kit/index.js'
import { tempDir } from './helpers.js'

const HOME = resolve(sep, 'home', 'u')
const MODULE = join(resolve(sep, 'nowhere'), 'lib', 'host.js')

test('reviewKeyFile: CORTEX_HOME when set (with ~ expanded), else ~/.cortex; never AIDLC_REVIEW_KEY', () => {
  assert.equal(reviewKeyFile({}, HOME), join(HOME, '.cortex', 'aidlc', 'review.key'))
  assert.equal(reviewKeyFile({ CORTEX_HOME: '  ' }, HOME), join(HOME, '.cortex', 'aidlc', 'review.key'))
  assert.equal(reviewKeyFile({ CORTEX_HOME: resolve(sep, 'data', 'cx') }, HOME), join(resolve(sep, 'data', 'cx'), 'aidlc', 'review.key'))
  assert.equal(reviewKeyFile({ CORTEX_HOME: '~/cx' }, HOME), join(HOME, 'cx', 'aidlc', 'review.key'))
  assert.equal(reviewKeyFile({ AIDLC_REVIEW_KEY: 'chosen-by-someone' }, HOME), join(HOME, '.cortex', 'aidlc', 'review.key'))
})

function memKeyFs(initial: Record<string, string> = {}): ReviewKeyFs & { files: Map<string, string>; creates: number } {
  const files = new Map(Object.entries(initial))
  const fs = {
    files, creates: 0,
    read: (path: string) => files.get(path) ?? null,
    create: (path: string, text: string) => {
      fs.creates += 1
      if (files.has(path)) return false
      files.set(path, text)
      return true
    },
  }
  return fs
}

const FILE = join(HOME, '.cortex', 'aidlc', 'review.key')
const bytes = (value: number) => () => Buffer.alloc(32, value)

test('loadReviewKey: made once from 32 random bytes, then read back unchanged', () => {
  const fs = memKeyFs()
  const first = loadReviewKey({ file: FILE, fs, random: bytes(0xab) })
  assert.deepEqual(first, { ok: true, key: 'ab'.repeat(32), created: true })
  assert.equal(fs.files.get(FILE), `${'ab'.repeat(32)}\n`)
  const again = loadReviewKey({ file: FILE, fs, random: bytes(0xcd) })
  assert.deepEqual(again, { ok: true, key: 'ab'.repeat(32), created: false }, 'an existing key is never replaced')
  assert.equal(fs.creates, 1)
})

test('loadReviewKey: another process that made the key first wins', () => {
  const fs = memKeyFs()
  const racing: ReviewKeyFs = {
    read: path => fs.read(path),
    create: (path, text) => {
      fs.files.set(path, `${'01'.repeat(32)}\n`)
      return fs.create(path, text)
    },
  }
  assert.deepEqual(loadReviewKey({ file: FILE, fs: racing, random: bytes(0xee) }), { ok: true, key: '01'.repeat(32), created: false })
})

test('loadReviewKey: a damaged or unreadable key answers kit-review-key and is not rewritten', () => {
  for (const text of ['', 'not-hex', 'AB'.repeat(32), 'ab'.repeat(31)]) {
    const fs = memKeyFs({ [FILE]: text })
    const result = loadReviewKey({ file: FILE, fs, random: bytes(1) })
    assert.equal(!result.ok && result.reason.code, 'kit-review-key', JSON.stringify(text))
    assert.equal(fs.files.get(FILE), text, 'the damaged file is left for the person')
  }
  const failing: ReviewKeyFs = { read: () => { throw new Error('EACCES: permission denied') }, create: () => true }
  const result = loadReviewKey({ file: FILE, fs: failing })
  assert.ok(!result.ok)
  assert.match(result.reason.message, /could not read or create its review key.*EACCES/su)
  const short = loadReviewKey({ file: FILE, fs: memKeyFs(), random: () => Buffer.alloc(8) })
  assert.equal(!short.ok && short.reason.code, 'kit-review-key')
})

test('createReviewKeySource keeps a found key and retries after a failure', () => {
  let broken = true
  const fs = memKeyFs()
  const source = createReviewKeySource({
    file: FILE, random: bytes(0x42),
    fs: { read: path => { if (broken) throw new Error('busy'); return fs.read(path) }, create: (path, text) => fs.create(path, text) },
  })
  assert.equal(source().ok, false)
  broken = false
  const found = source()
  assert.ok(found.ok)
  broken = true
  assert.deepEqual(source(), { ok: true, key: '42'.repeat(32), created: false }, 'kept for the host lifetime, not read again')
})

test('nodeReviewKeyFs: creates the folder and the file once, owner-only where the platform has modes, never overwrites', () => {
  const tmp = tempDir('aidlc-key-')
  try {
    const file = join(tmp.path, 'home', 'aidlc', 'review.key')
    const made = loadReviewKey({ file, fs: nodeReviewKeyFs })
    assert.ok(made.ok && made.created)
    assert.match(readFileSync(file, 'utf8'), /^[0-9a-f]{64}\n$/u)
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0, 'no group or other access')
    assert.equal(nodeReviewKeyFs.create(file, 'other\n'), false)
    const read = loadReviewKey({ file, fs: nodeReviewKeyFs })
    assert.ok(read.ok && !read.created && made.ok && read.key === made.key)
    assert.deepEqual(readdirSync(join(tmp.path, 'home', 'aidlc')), ['review.key'], 'no temporary file is left behind')
    writeFileSync(file, 'damaged')
    assert.equal(loadReviewKey({ file, fs: nodeReviewKeyFs }).ok, false)
  } finally {
    tmp.remove()
  }
})

// Hand-off review H1-08 / H4-12: one resolution of the Cortex home for the key, the saved host
// facts and the old kit folder.
test('cortexHome: CORTEX_HOME as the core reads it (blank = unset, ~ expanded, relative against the current folder), else ~/.cortex', () => {
  assert.equal(cortexHome({}, HOME), join(HOME, '.cortex'))
  assert.equal(cortexHome({ CORTEX_HOME: '' }, HOME), join(HOME, '.cortex'))
  assert.equal(cortexHome({ CORTEX_HOME: ' \t' }, HOME), join(HOME, '.cortex'))
  assert.equal(cortexHome({ CORTEX_HOME: '~' }, HOME), HOME)
  assert.equal(cortexHome({ CORTEX_HOME: '~/cx' }, HOME), join(HOME, 'cx'))
  assert.equal(cortexHome({ CORTEX_HOME: '~\\cx' }, HOME), join(HOME, 'cx'))
  assert.equal(cortexHome({ CORTEX_HOME: resolve(sep, 'data', 'cx') }, HOME), resolve(sep, 'data', 'cx'))
  assert.equal(cortexHome({ CORTEX_HOME: 'rel/cx' }, HOME), resolve('rel/cx'))
  assert.equal(cortexHomeConfigured({}), false)
  assert.equal(cortexHomeConfigured({ CORTEX_HOME: '  ' }), false)
  assert.equal(cortexHomeConfigured({ CORTEX_HOME: 'x' }), true)
  // The key file and the old kit folder sit under that one folder, whatever the spelling.
  for (const value of ['~/cx', 'rel/cx', resolve(sep, 'data', 'cx')]) {
    const env = { CORTEX_HOME: value }
    assert.equal(reviewKeyFile(env, HOME), join(cortexHome(env, HOME), 'aidlc', 'review.key'), value)
    assert.ok(legacyKitFolders(MODULE, env, HOME).includes(join(cortexHome(env, HOME), 'aidlc')), value)
  }
  assert.ok(!legacyKitFolders(MODULE, {}, HOME).includes(join(HOME, '.cortex', 'aidlc')), 'the default home was never an old kit folder')
})

test('the review key travels under the name the kit reads', () => {
  assert.equal(REVIEW_KEY_VAR, 'AIDLC_REVIEW_KEY')
  for (const ownsBaseEnv of [false, true]) {
    const { env } = kitProcessEnv({ base: {}, ownsBaseEnv, workspace: resolve(sep, 'w'), hooksDir: resolve(sep, 'k', 'h'), reviewKey: 'ab'.repeat(32) })
    assert.equal(env[REVIEW_KEY_VAR], 'ab'.repeat(32))
  }
})
