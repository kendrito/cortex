/**
 * Language of a source file by extension, header detection and test-file detection.
 */

import type { Lang } from './types.js'
import { basename, extname, posix } from './util.js'

const BY_EXT: Readonly<Record<string, Lang>> = {
  '.c': 'c',
  '.h': 'cpp', // headers are read with the C++ grammar: it accepts C headers, the C grammar rejects C++ ones
  '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.c++': 'cpp', '.hh': 'cpp', '.hpp': 'cpp', '.hxx': 'cpp', '.h++': 'cpp', '.ipp': 'cpp', '.tpp': 'cpp', '.inl': 'cpp',
  '.rs': 'rust',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescript',
  '.py': 'python', '.pyi': 'python',
  '.go': 'go',
}

const HEADER_EXTS = new Set(['.h', '.hh', '.hpp', '.hxx', '.h++', '.ipp', '.tpp', '.inl'])

/** The language of a path, or null when the indexer does not read it. */
export function langOf(path: string, cHeadersAsC = false): Lang | null {
  const ext = extname(path)
  if (ext === '.h' && cHeadersAsC) return 'c'
  return BY_EXT[ext] ?? null
}

/** A C or C++ header. */
export function isHeader(path: string): boolean {
  return HEADER_EXTS.has(extname(path))
}

/** C and C++ share one resolver; so do JavaScript and TypeScript. */
export function family(lang: Lang): 'cfamily' | 'rust' | 'js' | 'python' | 'go' {
  if (lang === 'c' || lang === 'cpp') return 'cfamily'
  if (lang === 'javascript' || lang === 'typescript') return 'js'
  return lang
}

/**
 * A test file by path convention: a test folder (`test`, `tests`, `__tests__`, `spec`, `testing`)
 * or a test name (`*_test.*`, `test_*.py`, `*.test.*`, `*.spec.*`, `*_spec.*`, `test.cpp`).
 */
export function isTestPath(path: string): boolean {
  const p = posix(path).toLowerCase()
  if (/(^|\/)(tests?|__tests__|specs?|testing)\//u.test(p)) return true
  const name = basename(p)
  return /^test[_.]|_test\.|\.test\.|\.spec\.|_spec\.|^tests?\.[a-z+]+$/u.test(name)
}
