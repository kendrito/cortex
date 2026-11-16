// Source rules checked by reading the source (MASTER-PLAN E.2 A10, E.4 #6193, #6485; A.1 Q7).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { test } from 'node:test'
import { packageRoot, walk } from './helpers.js'

const root = packageRoot()
const src = (...parts: string[]): string[] => walk(join(root, 'src', ...parts), path => /\.(ts|tsx)$/u.test(path))
const rel = (path: string): string => relative(root, path).split(sep).join('/')
/** Source text with comments removed (rules apply to code, not to the prose that states them). */
const code = (path: string): string => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`])\/\/.*$/gmu, '$1')

test('no Session.append of any aidlc/* type anywhere in the integration, and no direct plugin-record append', () => {
  const hits: string[] = []
  for (const file of src()) {
    const text = code(file)
    if (/\.append\(\s*['"`]aidlc\//u.test(text)) hits.push(`${rel(file)}: append('aidlc/...')`)
    if (/\bappendPluginRecord\b/u.test(text)) hits.push(`${rel(file)}: appendPluginRecord`)
  }
  for (const file of [...src('host'), join(root, 'src', 'host.ts')]) {
    if (/['"`]aidlc\/(activate|run|agent|detect|tick|snapshot)['"`]/u.test(code(file))) hits.push(`${rel(file)}: bare aidlc/ event type`)
  }
  assert.deepEqual(hits, [])
})

test('records reach the log only through ctx.aidlcRecords, from one place in the host', () => {
  const writers = src('host').filter(file => /aidlcRecords\s*\.\s*append\(/u.test(code(file))).map(rel)
  assert.deepEqual(writers, ['src/host/runtime.ts'])
})

test('#6193: no host code uses a return value of ctx.throttle or ctx.debounce', () => {
  const hits = src('host').filter(file => /(=|return|\()\s*(this\.)?ctx\.(throttle|debounce)\(/u.test(code(file))).map(rel)
  assert.deepEqual(hits, [])
})

test('the projection handle is awaited and retained; the deprecated registry read is not used', () => {
  const hits = src('host').filter(file => /sessionProjections\.stateOf\(/u.test(code(file))).map(rel)
  assert.deepEqual(hits, [])
  const runtime = code(join(root, 'src', 'host', 'runtime.ts'))
  assert.match(runtime, /await this\.ctx\.sessionProjections\.register\(aidlcProjection\)/u)
  const map = readFileSync(join(root, 'src', 'host', 'projection-map.d.ts'), 'utf8')
  assert.match(map, /aidlc: SessionProjectionSummaryExcluded<AidlcLive>/u)
  assert.match(code(join(root, 'src', 'host', 'projections.ts')), /summary: false/u)
})

test('no network calls and no maker names in the host code', () => {
  const hits: string[] = []
  for (const file of src('host')) {
    const text = code(file)
    if (/\bfetch\(\s*['"`]https?:|\bhttps?\.request\(|new WebSocket\(|from ['"]node:(http|https|net|dgram|tls)['"]/u.test(text)) hits.push(`${rel(file)}: network`)
    if (/claude|anthropic|openai|codex/iu.test(readFileSync(file, 'utf8'))) hits.push(`${rel(file)}: maker name`)
  }
  assert.deepEqual(hits, [])
})

test('the core imports the three wave 8 entries by fixed path and each exports apply(ctx, registries)', () => {
  const index = code(join(root, 'src', 'host', 'index.ts'))
  for (const entry of ['loop', 'agents', 'campaign']) {
    assert.match(index, new RegExp(`from '\\./${entry}/index\\.js'`, 'u'))
    assert.match(code(join(root, 'src', 'host', entry, 'index.ts')), /export function apply\(/u)
  }
})

test('the kit is never called on a turn path: session/event and agent/created handlers do not await the kit', () => {
  const runtime = readFileSync(join(root, 'src', 'host', 'runtime.ts'), 'utf8')
  const onEvent = runtime.slice(runtime.indexOf('  onEvent(session'), runtime.indexOf('  // ---- tools and the guide section'))
  assert.ok(onEvent.length > 0)
  assert.ok(!/\bawait\b/u.test(onEvent), 'onEvent is synchronous')
  const created = runtime.slice(runtime.indexOf('  async agentCreated('), runtime.indexOf('  agentDisposed('))
  assert.ok(!/await this\.(kit|runner)|await this\.refresh/u.test(created))
})

test('kit drift: the denial wordings the host reads are still the ones the vendored kit prints (L1 w1)', () => {
  const kitFile = (...parts: string[]): string => readFileSync(join(root, 'kit', 'aidlc', 'cli', ...parts), 'utf8')
  /** Python source with adjacent string literals joined, so a phrase split over two source lines reads as one. */
  const joined = (text: string): string => text.replace(/"[ \t]*\r?\n[ \t]*f?"/gu, '')
  // The guard command prints its denial after this prefix, so the host patterns must not be anchored.
  assert.ok(kitFile('commands', 'review', 'guards.py').includes('"AIDLC policy denied this tool call: {denial}"'), 'the prefix of the guard command')
  const policy = kitFile('orchestration', 'harness_policy.py')
  assert.ok(policy.includes('names, or may expand to, a command that creates or'), 'the human-only denial (_denial_text)')
  assert.ok(joined(policy).includes('{words}` names, or may expand to, a command that creates or seals a human approval'), 'the phrase KIT_HUMAN_DENIAL matches')
  assert.ok(joined(policy).includes('brace expansion is larger than the human-approval guard can judge'), 'the phrase KIT_TOO_LARGE matches (_TOO_LARGE)')
  assert.match(policy, /_HUMAN_COMMANDS = \(\("review", \("approve", "attest", "init", "finalize"\)\),\s+\("run", \("approve", "answer"\)\)\)/u, 'the human-only commands and their actions')
  // The host patterns hold the same phrases, with no ^ in front.
  const guards = readFileSync(join(root, 'src', 'host', 'guards.ts'), 'utf8')
  assert.ok(guards.includes('const KIT_HUMAN_DENIAL = /`(?:review|run) [a-z]+` names, or may expand to, a command that creates or seals a human approval/u'))
  assert.ok(guards.includes('const KIT_TOO_LARGE = /brace expansion is larger than the human-approval guard can judge/u'))
})
