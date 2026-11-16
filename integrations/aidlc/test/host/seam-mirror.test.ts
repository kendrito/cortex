// Hand-off review round 2 (R2-06): the declarations copied into the host type check
// (`apps/cli/tests/aidlc-host-seam.types.ts`, below each "mirror of <file>: <names>" line) stay
// equal to their sources in this package. The seam file belongs to the Cortex checkout: when this
// package is tested outside it, the test is skipped with a message.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { packageRoot } from './helpers.js'

const SEAM = resolve(packageRoot(), '..', '..', 'apps', 'cli', 'tests', 'aidlc-host-seam.types.ts')
const read = (path: string): string => readFileSync(path, 'utf8').replace(/\r\n/gu, '\n')

/** The text of `interface NAME { ... }` or `type NAME = ...` (one line) in `text`, without `export`. */
function declaration(text: string, name: string, exported: boolean): string | null {
  const found = new RegExp(`^${exported ? 'export ' : ''}(interface|type) ${name}\\b`, 'mu').exec(text)
  if (found === null) return null
  if (found[1] === 'type') {
    const end = text.indexOf('\n', found.index)
    return text.slice(found.index, end === -1 ? text.length : end).replace(/^export /u, '')
  }
  let depth = 0
  for (let i = text.indexOf('{', found.index); i >= 0 && i < text.length; i++) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}' && --depth === 0) return text.slice(found.index, i + 1).replace(/^export /u, '')
  }
  return null
}

/** Comments out, white space as one blank. */
const plain = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '').replace(/\s+/gu, ' ').trim()

test('R2-06: every declaration mirrored in the host seam file equals its source in this package', t => {
  if (!existsSync(SEAM)) {
    t.skip(`the host seam file is not here (${SEAM}): this package is tested outside the Cortex checkout`)
    return
  }
  const seam = read(SEAM)
  const rows = [...seam.matchAll(/^\/\/ mirror of (integrations\/aidlc\/src\/host\/[\w/.-]+): (.+)$/gmu)]
  assert.ok(rows.length > 0, 'the seam file names its sources on "mirror of" lines')
  let compared = 0
  for (const row of rows) {
    const rel = row[1]!
    const path = join(packageRoot(), ...rel.replace(/^integrations\/aidlc\//u, '').split('/'))
    assert.ok(existsSync(path), `${rel} exists`)
    const source = read(path)
    for (const name of row[2]!.split(',').map(part => part.trim()).filter(part => part !== '')) {
      const copy = declaration(seam, name, false)
      const original = declaration(source, name, true)
      assert.ok(copy !== null, `${name} is declared in the seam file`)
      assert.ok(original !== null, `${name} is exported by ${rel}`)
      assert.equal(plain(copy), plain(original), `${name} of ${rel} is copied word for word`)
      compared += 1
    }
  }
  assert.ok(compared >= 23, `at least the 23 mirrored declarations are compared (${String(compared)})`)
  // Copied, never imported: the host project may not import a source file of this package.
  assert.doesNotMatch(seam, /from '[^']*integrations\/aidlc/u)
})
