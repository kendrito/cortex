// Source rules of the loop package (MASTER-PLAN E.2 A11, A.5, #6450, privacy rules): no model
// tool, `resume` called only by the loop's own goal module, the person's words only on the
// request-changes path, no network call, no maker names, no deprecated projection read.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { packageRoot, walk } from '../host/helpers.js'

const root = packageRoot()
const files = walk(join(root, 'src', 'host', 'loop'), path => path.endsWith('.ts'))
const source = (path: string): string => readFileSync(path, 'utf8')
/** The code of a file without its comments (block and line), so prose never trips a rule. */
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '')
const name = (path: string): string => relative(root, path).replace(/\\/gu, '/')

test('the loop registers no model tool', () => {
  assert.ok(files.length >= 8)
  for (const file of files) assert.doesNotMatch(code(file), /registerTool\s*\(|defineTool\s*\(/u, name(file))
})

test('the goal service resume is called only in goal.ts; LoopGoal.resume only from the loop and its action routes', () => {
  for (const file of files) {
    const text = code(file)
    if (!file.endsWith('goal.ts')) assert.doesNotMatch(text, /goals\.resume\s*\(/u, name(file))
    if (!/[\\/](loop|actions|goal)\.ts$/u.test(file)) assert.doesNotMatch(text, /goal\.resume\s*\(/u, name(file))
  }
})

test('only the request-changes note is posted as the person (#6450)', () => {
  // Where a message is built (the port call), not the HostMessageKind type member in ports.ts.
  const hits = files.flatMap(file => [...code(file).matchAll(/message\(\{\s*kind: 'person'/gu)].map(() => name(file)))
  assert.equal(hits.length, 1, hits.join(', '))
  assert.equal(hits[0], 'src/host/loop/actions.ts')
})

test('no network call, no deprecated projection read, no maker names', () => {
  for (const file of files) {
    const text = code(file)
    assert.doesNotMatch(text, /\bfetch\s*\(|node:https?|node:net|WebSocket|XMLHttpRequest/u, name(file))
    assert.doesNotMatch(text, /sessionProjections\.stateOf|\.stateOf\(\s*session\s*,/u, name(file))
    // Synchronous session log reads are deprecated upstream; the run record comes from the controller's inspect.
    assert.doesNotMatch(text, /\.snapshotEvents\s*\(|\.ownEvents\s*\(/u, name(file))
    assert.doesNotMatch(source(file), /claude|anthropic|openai|chatgpt|gemini|codex/iu, name(file))
  }
})
