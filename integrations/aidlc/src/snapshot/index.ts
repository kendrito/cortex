/**
 * Workspace parsers and the snapshot builder (MASTER-PLAN A.3, A.4, A.6; package A05).
 * Host-side only: `fs.ts` imports `node:fs/promises`; everything else is pure.
 */

export * from './text.js'
export * from './neutral.js'
export * from './toml.js'
export * from './config.js'
export * from './parse.js'
export * from './kit.js'
export * from './gates.js'
export * from './workspace.js'
export * from './body.js'
export * from './diff.js'
export * from './builder.js'
export * from './fs.js'
