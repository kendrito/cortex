import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openTreeSitter, vendorDir } from '../../src/campaign/indexer/treesitter.js'
import { errorCount } from '../../src/campaign/indexer/treesitter.js'

interface Vendored { packages: { name: string; files: { path: string; sha256: string; size: number }[]; licenseFile: string; licenseSha256: string }[] }

test('the vendored files are present, unchanged and licensed (VENDORED.json hashes)', () => {
  const found = vendorDir()
  if (found === null) assert.fail('vendor/tree-sitter found by walking up from the module')
  const dir: string = found
  const manifest = JSON.parse(readFileSync(join(dir, 'VENDORED.json'), 'utf8')) as Vendored
  assert.equal(manifest.packages.length, 4)
  for (const pkg of manifest.packages) {
    for (const file of pkg.files) {
      const bytes: Buffer = readFileSync(join(dir, file.path))
      assert.equal(bytes.length, file.size, `${file.path} size`)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, `${file.path} sha256`)
    }
    const licence: Buffer = readFileSync(join(dir, pkg.licenseFile))
    assert.equal(createHash('sha256').update(licence).digest('hex'), pkg.licenseSha256, `${pkg.licenseFile} sha256`)
    assert.match(licence.toString('utf8'), /MIT License|Permission is hereby granted/u)
  }
})

test('the runtime and the C, C++ and Rust grammars load from disk with the network disabled', async () => {
  const calls: string[] = []
  const realFetch = globalThis.fetch
  const g = globalThis as unknown as { fetch: unknown; XMLHttpRequest: unknown }
  const realXhr = g.XMLHttpRequest
  g.fetch = (...args: unknown[]) => { calls.push(`fetch ${String(args[0])}`); throw new Error('network disabled in this test') }
  g.XMLHttpRequest = class { constructor() { calls.push('XMLHttpRequest'); throw new Error('network disabled in this test') } }
  try {
    const ts = await openTreeSitter()
    const snippets = {
      c: 'int add(int a, int b) { return a + b; }\n',
      cpp: 'namespace n { template <typename T> struct S { T v; T get() const { return v; } }; int f() { return S<int>{1}.get(); } }\n',
      rust: 'struct P { x: i32 }\nimpl P { fn get(&self) -> i32 { self.x } }\nfn main() { let p = P { x: 1 }; println!("{}", p.get()); }\n',
    } as const
    for (const lang of ['c', 'cpp', 'rust'] as const) {
      const parser = await ts.parser(lang)
      assert.ok(parser !== null, `${lang} grammar loaded`)
      const tree = parser.parse(snippets[lang])
      assert.ok(tree !== null)
      assert.equal(tree.rootNode.hasError, false, `${lang} snippet parses without errors`)
      assert.equal(errorCount(tree.rootNode), 0)
      tree.delete()
      parser.delete()
    }
    assert.deepEqual(ts.loaded().sort(), ['c', 'cpp', 'rust'])
  } finally {
    g.fetch = realFetch
    g.XMLHttpRequest = realXhr
  }
  assert.deepEqual(calls, [], 'no fetch and no XMLHttpRequest was attempted')
})

test('a missing vendor folder is a clean error (the ladder then falls to the next tier)', async () => {
  await assert.rejects(openTreeSitter({ dir: join(process.cwd(), 'no-such-folder') }), /not vendored/u)
})
