/**
 * Workspace fixtures of maps/translation.md section 4, built through the real aggregation
 * (`summarizeEntries`) from synthetic path lists with line counts:
 *   A: 48,210 lines of C++ in 312 files (CMake, GoogleTest)
 *   B: a small Python repository, 1,200 lines in 12 files (pyproject)
 *   C: 30,000 lines of JavaScript in 400 files (React, Jest, npm; no tsconfig)
 *   D: an empty folder
 *   E: fixture B plus an `aidlc/` folder with three task files (general auto-start)
 */

import { summarizeEntries } from '../../../src/detect/index.js'
import type { PathEntry, WorkspaceSummary } from '../../../src/detect/index.js'

/** Spreads `total` lines over `count` files as evenly as integers allow. */
function spread(count: number, total: number): number[] {
  const base = Math.floor(total / count)
  const extra = total - base * count
  return Array.from({ length: count }, (_, index) => base + (index < extra ? 1 : 0))
}

export function entriesA(): PathEntry[] {
  const lines = spread(312, 48_210)
  const entries: PathEntry[] = lines.map((count, index) => ({
    path: `src/mod${String(index % 12)}/file${String(index)}${index % 3 === 2 ? '.h' : '.cpp'}`,
    lines: count,
  }))
  entries.push(
    { path: 'CMakeLists.txt' }, { path: 'src/CMakeLists.txt' }, { path: 'third_party/googletest/CMakeLists.txt' },
    { path: 'README.md' }, { path: 'docs/design.md' }, { path: 'LICENSE' },
  )
  return entries
}

export function entriesB(): PathEntry[] {
  const lines = spread(12, 1_200)
  const entries: PathEntry[] = lines.map((count, index) => ({
    path: index < 9 ? `pipeline/step${String(index)}.py` : `tests/test_step${String(index)}.py`,
    lines: count,
  }))
  entries.push({ path: 'pyproject.toml' }, { path: 'README.md' })
  return entries
}

export function entriesC(): PathEntry[] {
  const lines = spread(400, 30_000)
  const entries: PathEntry[] = lines.map((count, index) => ({
    path: index === 0 ? 'jest.config.js' : `src/components/part${String(index)}${index % 2 === 0 ? '.jsx' : '.js'}`,
    lines: count,
  }))
  entries.push({ path: 'package.json' }, { path: 'public/index.html' }, { path: 'README.md' })
  return entries
}

export const fixtureA = (): WorkspaceSummary => summarizeEntries(entriesA(), { source: 'git' })
export const fixtureB = (): WorkspaceSummary => summarizeEntries(entriesB(), { source: 'git' })
export const fixtureC = (): WorkspaceSummary => summarizeEntries(entriesC(), { source: 'git', dependencies: ['react', 'react-dom', 'jest'] })
export const fixtureD = (): WorkspaceSummary => summarizeEntries([], { source: 'walk' })
export const fixtureE = (): WorkspaceSummary => summarizeEntries(
  [...entriesB(), { path: 'aidlc/plans/plan.md' }, { path: 'aidlc/tasks/task-1.md' }, { path: 'aidlc/tasks/m1/task-2.md' }, { path: 'aidlc/tasks/task-3.md' }],
  { source: 'git' },
)

export const FIXTURES = { A: fixtureA, B: fixtureB, C: fixtureC, D: fixtureD, E: fixtureE } as const
export type FixtureName = keyof typeof FIXTURES
