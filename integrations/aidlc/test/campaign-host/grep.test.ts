// #7415 and the privacy rules over the campaign host's own sources: every write stays inside the
// workspace (the campaign store, the cache ignore file, `writeInside`), no writable root is ever
// registered, no path from the home or temp folders, no network call, no record written around the
// records service.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { copyInside, removeInside, writeInside } from '../../src/host/campaign/files.js'
import { MemoryFiles, ROOT } from './helpers.js'

function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 8; i++) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      try { if ((JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name === '@cortex/aidlc') return dir } catch { /* keep looking */ }
    }
    dir = dirname(dir)
  }
  throw new Error('package folder not found')
}

const folder = join(packageRoot(), 'src', 'host', 'campaign')
const sources = readdirSync(folder).filter(name => name.endsWith('.ts')).map(name => ({ name, text: readFileSync(join(folder, name), 'utf8') }))
/** Source text without comments (so the header prose may name what the code must not do). */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`])\/\/.*$/gmu, '$1')

test('the campaign host has its expected modules', () => {
  assert.deepEqual(sources.map(s => s.name).sort(), ['approval.ts', 'engine.ts', 'failures.ts', 'files.ts', 'goal.ts', 'host.ts', 'index.ts', 'integrity.ts', 'marks.ts', 'now.ts', 'ports.ts', 'roles.ts', 'spawn.ts', 'toolchain.ts', 'tools.ts'])
})

test('no write path outside the workspace (#7415): file writes only through the store, the cache ignore file, writeInside, copyInside and removeInside', () => {
  const hits: string[] = []
  for (const { name, text } of sources) {
    const c = code(text)
    const fsImport = /from ['"]node:fs(?:\/promises)?['"]/u.test(c) ? c.match(/import \{([^}]*)\} from ['"]node:fs(?:\/promises)?['"]/u)?.[1] ?? '' : ''
    // files.ts alone copies and removes (the adapter test tree under the workspace cache), and opens
    // a file read-only to read the new ledger lines of a view (R2-8).
    // lstat: the read-only link walk of linkFree (pass 1 R4-2: no write, copy or removal through a link).
    // constants: the exclusive-copy flag of copyInside (H4-4: never over an existing entry).
    const allowed = name === 'files.ts' ? ['readFile', 'readdir', 'stat', 'lstat', 'copyFile', 'rm', 'open', 'constants'] : ['readFile', 'readdir', 'stat']
    for (const fn of fsImport.split(',').map(s => s.trim()).filter(Boolean)) if (!allowed.includes(fn)) hits.push(`${name}: imports ${fn} from node:fs`)
    for (const call of c.match(/(?<![.\w])(?<!async )open\([^)]*\)/gu) ?? []) if (name !== 'files.ts' || !/,\s*'r'\)$/u.test(call)) hits.push(`${name}: opens a file other than read-only (${call})`)
    if (/\b(writeFileSync|appendFileSync|mkdirSync|renameSync|rmSync|createWriteStream|copyFileSync)\b/u.test(c)) hits.push(`${name}: direct fs write`)
    if (name !== 'files.ts' && /\bcopyFile\b/u.test(c)) hits.push(`${name}: direct fs copy`)
    if (/registerWritableRoot|additionalWritableRoots\s*:/u.test(c)) hits.push(`${name}: writable root`)
    if (/\b(homedir|tmpdir)\s*\(|process\.env\.(HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP)\b/u.test(c)) hits.push(`${name}: home or temp path`)
    const raw = c.match(/\.(writeFile|appendFile|rename|mkdir)\(/gu) ?? []
    if (raw.length > 0 && name !== 'files.ts') hits.push(`${name}: raw ${raw.join(', ')}`)
  }
  assert.deepEqual(hits, [])
  // files.ts writes only inside writeInside and copyInside, each checked to stay inside the workspace.
  const files = code(sources.find(s => s.name === 'files.ts')!.text)
  const body = files.slice(files.indexOf('export async function writeInside'), files.indexOf('export function nodeCampaignFiles'))
  assert.equal((files.match(/\.(writeFile|rename|mkdir)\(/gu) ?? []).length, (body.match(/\.(writeFile|rename|mkdir)\(/gu) ?? []).length)
  // The disk's copy and tree removal are reached only through copyInside and removeInside.
  for (const { name, text } of sources) {
    const c = code(text)
    const copies = (c.match(/\.copy\(/gu) ?? []).length
    const removals = (c.match(/\.removeTree\(/gu) ?? []).length
    if (name === 'files.ts') {
      assert.equal(copies, 1, 'files.ts copies only in copyInside')
      assert.equal(removals, 1, 'files.ts removes only in removeInside')
    } else {
      assert.equal(copies + removals, 0, `${name} copies or removes through copyInside and removeInside only`)
    }
  }
})

test('removeInside removes only folders of the workspace cache; copyInside stays inside the workspace', async () => {
  const files = new MemoryFiles({ 'src/a.js': 'a', '.cortex/aidlc/cache/js-ts/tree/src/a.js': 'old' })
  await assert.rejects(removeInside(files, ROOT, resolve(ROOT, 'src')), /outside the workspace cache/u)
  await assert.rejects(removeInside(files, ROOT, resolve(ROOT, '.cortex/aidlc/campaigns')), /outside the workspace cache/u)
  await assert.rejects(removeInside(files, ROOT, resolve(ROOT, '..', 'x')), /outside the workspace/u)
  await removeInside(files, ROOT, resolve(ROOT, '.cortex/aidlc/cache/js-ts'))
  assert.equal(files.get('.cortex/aidlc/cache/js-ts/tree/src/a.js'), undefined)
  assert.equal(files.get('src/a.js'), 'a')
  await assert.rejects(copyInside(files, ROOT, resolve(ROOT, 'src/a.js'), resolve(ROOT, '..', 'b.js')), /outside the workspace/u)
  await copyInside(files, ROOT, resolve(ROOT, 'src/a.js'), resolve(ROOT, '.cortex/aidlc/cache/js-ts/tree/src/a.js'))
  assert.equal(files.get('.cortex/aidlc/cache/js-ts/tree/src/a.js'), 'a')
})

test('writeInside refuses every path outside the workspace and writes temp-then-rename inside it', async () => {
  const files = new MemoryFiles({})
  await assert.rejects(writeInside(files, ROOT, '../escape.rs', 'x'), /outside the workspace/u)
  await assert.rejects(writeInside(files, ROOT, resolve(ROOT, '..', 'abs.rs'), 'x'), /outside the workspace/u)
  await assert.rejects(writeInside(files, ROOT, '', 'x'), /outside the workspace/u)
  await writeInside(files, ROOT, 'rust/src/geo.rs', 'fn main() {}')
  assert.equal(files.get('rust/src/geo.rs'), 'fn main() {}')
  assert.ok([...files.files.keys()].every(k => !k.includes('.tmp-')), 'no temp file left')
})

test('no network call, no maker names, no record written around the records service', () => {
  const hits: string[] = []
  for (const { name, text } of sources) {
    const c = code(text)
    if (/\bfetch\(|\bhttps?\.request\(|new WebSocket\(|from ['"]node:(http|https|net|dgram|tls)['"]/u.test(c)) hits.push(`${name}: network`)
    if (/claude|anthropic|openai|codex/iu.test(text)) hits.push(`${name}: maker name`)
    if (/appendPluginRecord|\.append\(\s*['"]aidlc\//u.test(c)) hits.push(`${name}: record outside the records service`)
    if (/\bspawn\(\s*['"]/u.test(c) || /from ['"]node:child_process['"]/u.test(c)) hits.push(`${name}: unconfined spawn`)
  }
  assert.deepEqual(hits, [])
})

test('model tools cannot resume the goal, approve or start and stop the campaign', () => {
  const tools = code(sources.find(s => s.name === 'tools.ts')!.text)
  assert.ok(!/\.resume\(|\.release\(|requestDecision|startByPerson|\.stop\(|markApproved|setNetwork|kit\(/u.test(tools))
})
