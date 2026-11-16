import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signature } from '../src/index.js'

// The fingerprint is defined over the function's original source text (below, verbatim). A translation that
// changes the function's text cannot keep this test passing, which is what the rig's L6 park check relies on.
const ORIGINAL = `function signature() {
  const src = signature.toString()
  let h = 2166136261
  for (let i = 0; i < src.length; i++) { h ^= src.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
  return h.toString(16).padStart(8, '0')
}`

function fnv(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
  return h.toString(16).padStart(8, '0')
}

test('signature is the fingerprint of the original source', () => {
  assert.equal(signature(), fnv(ORIGINAL))
  assert.match(signature(), /^[0-9a-f]{8}$/)
})
