/**
 * The kit layer (MASTER-PLAN A.2 `src/kit/`): the vendored kit's lookup, the Python probe, the
 * argv builders and the runner. Nothing in the legacy core.ts, host.ts or client.ts imports this
 * before wave 7 (E.1); the host plugin (A10) wires it to `ctx.subprocess` and the settings.
 */
export * from './allowlist.js'
export * from './args.js'
export * from './constants.js'
export * from './env.js'
export * from './git-safety.js'
export * from './home.js'
export * from './locate.js'
export * from './names.js'
export * from './python.js'
export * from './review-key.js'
export * from './runner.js'
export * from './setup.js'
export * from './spawn.js'
export * from './write-paths.js'
