/**
 * Windows lane for the sandbox-local suites that run natively on win32. The
 * root config skips this whole package on Windows (most of its e2e suites
 * need bash, bwrap or sandbox-exec), which would also skip the windows-acl
 * rung's own suites: the repository-metadata guard (mocked and native) and
 * the ACL grants. `local.spec.ts` stays out of this lane: its POSIX and
 * Seatbelt cases expect POSIX paths, and the root config runs it on POSIX.
 * Run from the repository root:
 *   vitest run --config packages/sandbox/sandbox-local/vitest.win32.config.ts
 */

import { fileURLToPath } from 'node:url'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { standardDecoratorPlugin, vitestExecArgv } from '../../../vitest.shared.ts'

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))

export default defineConfig({
  root: repositoryRoot,
  plugins: [tsconfigPaths({ root: repositoryRoot, projects: ['./tsconfig.base.json'] }), standardDecoratorPlugin()],
  test: {
    execArgv: vitestExecArgv,
    pool: 'forks',
    setupFiles: ['./scripts/test-proxy-environment.ts', './scripts/test-invariants.ts', './scripts/test-dom-environment.ts'],
    include: [
      'packages/sandbox/sandbox-local/tests/git-guard.spec.ts',
      'packages/sandbox/sandbox-local/tests/git-guard-acl.spec.ts',
      'packages/sandbox/sandbox-local/tests/acl-grants.spec.ts',
    ],
  },
})
