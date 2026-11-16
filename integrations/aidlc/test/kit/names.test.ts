// Maker-name detection (MASTER-PLAN A.6 "Maker names"): one constant, case-insensitive, paths are data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAKER_NAMES, findMakerNames, findMakerNamesInJson, hasMakerName } from '../../src/kit/index.js'

test('the constant holds the two product names and the two company names, lower case', () => {
  assert.equal(MAKER_NAMES.length, 4)
  for (const name of MAKER_NAMES) assert.equal(name, name.toLowerCase())
})

test('names are found in any case and inside longer words, with counts', () => {
  const [product, , company] = MAKER_NAMES as [string, string, string, string]
  const text = `${product.toUpperCase()}.md, the ${product}-code adapter and ${company[0]?.toUpperCase()}${company.slice(1)}`
  assert.deepEqual(findMakerNames(text), { [product]: 2, [company]: 1 })
  assert.equal(hasMakerName(text), true)
  assert.equal(hasMakerName('the generic adapter (AI_AGENT.md)'), false)
  assert.deepEqual(findMakerNames(''), {})
  // The global pattern keeps no state between calls.
  assert.equal(hasMakerName(text), true)
  assert.deepEqual(findMakerNames(text), { [product]: 2, [company]: 1 })
})

test('JSON scan: string values only, path keys and bare paths skipped, machine folders stripped', () => {
  const product = MAKER_NAMES[0] as string
  const machine = `C:\\Users\\me\\${product}-work\\ws`
  const value = {
    gates: [{ findings: [
      { level: 'error', message: `install the ${product} hooks`, location: `aidlc/adapters/${product}-code/README.md` },
      { level: 'info', message: `nothing to check in ${machine}`, location: null },
    ] }],
    file: `${product}.md`,
    listed: [`aidlc/adapters/${product}-code/${product.toUpperCase()}.md`, 'no name here'],
    [`${product}_key`]: 'plain value',
    count: 3,
  }
  const hits = findMakerNamesInJson(value, [machine])
  assert.deepEqual(hits.map(hit => hit.at), ['$.gates[0].findings[0].message'])
  assert.deepEqual(hits[0]?.names, { [product]: 1 })
  // Without stripping, the machine folder would count.
  assert.ok(findMakerNamesInJson(value).some(hit => hit.at === '$.gates[0].findings[1].message'))
})
