/**
 * What the vendored kit is made of (MASTER-PLAN A.6). The kit is copied as a source tree, byte for
 * byte, from one commit of the kit repository: exactly the files `init`, `upgrade` and the kit-side
 * fallbacks read, and none of the kit repository's own work records.
 *
 * `scripts/vendor-kit.mjs` carries the same three lists between `allowlist:*`, `exclude:*` and
 * `adoption-plan:*` markers (it is plain JavaScript and cannot import this file);
 * test/kit/vendored.test.ts fails when the copies differ.
 */

/** Paths relative to the kit repository root. A trailing `/` covers the whole folder. */
export const KIT_ALLOW: readonly string[] = [
  'aidlc/cli/',
  'aidlc/aidlc.config.toml',
  'aidlc/README.md',
  'aidlc/process-flow.md',
  'aidlc/standards.md',
  'aidlc/profiles.md',
  'aidlc/core/',
  'aidlc/templates/',
  'aidlc/adapters/',
  'aidlc/examples/conftest.py',
  'aidlc/examples/project-magnum/',
  'aidlc/examples/walkthrough/',
  'aidlc/examples/reference-stack/',
  'aidlc/agents/README.md',
  'aidlc/agents/defaults/',
  'aidlc/packs/',
  'aidlc/workflows/',
  'aidlc/schemas/',
  'aidlc/evals/README.md',
  'aidlc/prompt/README.md',
  'pyproject.toml',
]

/**
 * Never vendored: the kit repository's own tasks, plans, reviews, handoffs, prompt log, roster
 * (it holds a real name and address), tracker, evaluation cases, development config, and the
 * repository's documentation, scripts, tests and agent instruction files. `KIT_EXCLUDE_EXCEPT`
 * lists the single allowed file inside an excluded folder.
 */
export const KIT_EXCLUDE: readonly string[] = [
  'aidlc/tasks/',
  'aidlc/plans/',
  'aidlc/reviews/',
  'aidlc/agent-handoffs/',
  'aidlc/prompt/',
  'aidlc/team.json',
  'aidlc/task-tracker.md',
  'aidlc/evals/cases/',
  'aidlc.config.toml',
  'docs/',
  'prompts/',
  'scripts/',
  'tests/',
  '.claude/',
  '.github/',
  'AGENTS.md',
  'CLAUDE.md',
  'CHANGELOG.md',
]
export const KIT_EXCLUDE_EXCEPT: readonly string[] = ['aidlc/prompt/README.md']

/** Files Cortex adds beside the copied kit inside `kit/`; none of them is under `kit/aidlc/`. */
export const KIT_LOCAL_FILES: readonly string[] = ['VENDORED.json', 'LICENSE', 'NAMES-REPORT.json', '.gitattributes']

/**
 * Runs the kit's own `adoption.plan(kit, target, mode)` for every adoption mode against an empty
 * target and prints `{ mode: [path, ...] }` (sorted). argv: kit root, a target path that does not
 * exist. Run as `python -I -S -B -c <this> <kit> <target>`: nothing is written.
 */
export const ADOPTION_PLAN_PY = [
  'import json, sys',
  'from pathlib import Path',
  'kit = Path(sys.argv[1]).resolve()',
  'sys.path.insert(0, str(kit))',
  'from aidlc.cli import adoption',
  'target = Path(sys.argv[2])',
  'print(json.dumps({m: sorted(c.path for c in adoption.plan(kit, target, m).changes) for m in adoption.MODE_ORDER}))',
].join('\n')

const covers = (rule: string, path: string): boolean => rule.endsWith('/') ? path.startsWith(rule) : path === rule

/** True when a kit-relative path (forward slashes) is one of the excluded paths. */
export function isExcludedKitPath(path: string): boolean {
  if (KIT_EXCLUDE_EXCEPT.includes(path)) return false
  if (path.split('/').includes('__pycache__') || path.endsWith('.pyc')) return true
  return KIT_EXCLUDE.some(rule => covers(rule, path))
}

/** True when a kit-relative path is vendored: on the allowlist and not excluded. */
export function isVendoredKitPath(path: string): boolean {
  return KIT_ALLOW.some(rule => covers(rule, path)) && !isExcludedKitPath(path)
}
