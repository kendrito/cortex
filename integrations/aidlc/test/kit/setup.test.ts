// Setup previews parsed into a SetupPlan (E.2 A02: `upgrade` preview parsed into a SetupPlan; the
// init preview feeds GET /api/aidlc/setup?preview=1). The texts follow the kit's own print format.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateSetupPlan } from '../../src/contract/index.js'
import { INIT_EXTRA_FILES, parseInitPreview, parseUpgradePreview } from '../../src/kit/index.js'

const valid = (plan: unknown) => {
  const result = validateSetupPlan(plan)
  assert.deepEqual(result.ok ? [] : result.problems, [])
}

const INIT_PREVIEW = [
  'adoption plan: mode=assisted',
  '  capabilities detected: python, react',
  '  create    aidlc/README.md  — governance mode',
  '  create    aidlc/core/gates.yml  — governance mode',
  '  keep      aidlc/templates/task.md  — already identical',
  '  skip      aidlc/standards.md  — present and modified locally; pass --force to replace',
  '  overwrite aidlc/process-flow.md  — differs; --force was given',
  '  create    aidlc/agents/defaults/planner.yml  — assisted mode',
  '  4 create, 1 keep, 1 overwrite, 1 skip',
  '  note: packs are chosen from the capabilities found',
  '  packs matching those capabilities: python, react',
  '',
  'Dry run — nothing was written. Re-run without --dry-run to apply.',
].join('\n')

test('init preview: actions mapped, the extra scaffold files listed, notes kept and neutralised', () => {
  const plan = parseInitPreview(INIT_PREVIEW, {
    workspace: '/w', profile: 'standard', mode: 'assisted',
    exists: path => path === '.gitignore' || path === 'aidlc/team.json',
    neutral: text => text.replace(/python/gu, 'PY'),
  })
  valid(plan)
  assert.equal(plan.kind, 'init')
  assert.equal(plan.agent, 'generic')
  const byPath = Object.fromEntries(plan.files.map(file => [file.path, file.action]))
  assert.equal(byPath['aidlc/README.md'], 'create')
  assert.equal(byPath['aidlc/templates/task.md'], 'keep')
  assert.equal(byPath['aidlc/standards.md'], 'keep', 'a locally changed file is left alone')
  assert.equal(byPath['aidlc/process-flow.md'], 'update')
  assert.equal(byPath['aidlc/agents/defaults/planner.yml'], 'create')
  for (const extra of INIT_EXTRA_FILES) assert.ok(extra in byPath, extra)
  assert.equal(byPath['.gitignore'], 'update')
  assert.equal(byPath['aidlc/team.json'], 'keep')
  assert.equal(byPath['AI_AGENT.md'], 'create')
  assert.equal(plan.count, plan.files.filter(file => file.action !== 'keep').length)
  assert.equal(plan.count, 4 + 4, 'three creates and one update from the kit, plus config, tracker, adapter file and .gitignore')
  assert.ok(plan.notes.some(note => note.includes('PY, react')), 'capabilities note, neutralised')
  assert.ok(plan.notes.includes('packs are chosen from the capabilities found'))
  assert.ok(!plan.files.some(file => file.path.includes('—')), 'reasons are not paths')
})

test('init preview: removals are counted in a note, never listed as files; paths are unique', () => {
  const text = ['adoption plan: mode=governance', '  remove    aidlc/workflows/defaults/x.yml  — orchestrated mode removed', '  create    aidlc/README.md  — governance mode', '  create    aidlc/README.md  — governance mode'].join('\n')
  const plan = parseInitPreview(text, { workspace: '/w', profile: 'minimal', mode: 'governance' })
  valid(plan)
  assert.equal(plan.files.filter(file => file.path === 'aidlc/README.md').length, 1)
  assert.ok(!plan.files.some(file => file.path.startsWith('aidlc/workflows')))
  assert.ok(plan.notes.some(note => /remove 1 files/u.test(note)))
})

test('init preview: more than 2,000 files are cut to the contract cap with a note; count stays the true total; scaffold rows keep their slots', () => {
  const lines = ['adoption plan: mode=orchestrated', ...Array.from({ length: 2500 }, (_, i) => `  create    aidlc/x/f${String(i)}.md  — orchestrated mode`)]
  const plan = parseInitPreview(lines.join('\n'), { workspace: '/w', profile: 'full', mode: 'orchestrated' })
  valid(plan)
  assert.equal(plan.files.length, 2000, 'listed rows are capped')
  assert.equal(plan.count, 2505, 'count = every file that would be created or updated (2,500 + 5 scaffold files)')
  assert.equal(plan.notes[0], '505 more files are not listed.')
  const listed = new Set(plan.files.map(file => file.path))
  for (const extra of INIT_EXTRA_FILES) assert.ok(listed.has(extra), `${extra} is listed inside the cap`)
  assert.ok(listed.has('aidlc/x/f1994.md'), 'the first 1,995 kit rows fill the rest')
  assert.ok(!listed.has('aidlc/x/f1995.md'))
})

const UPGRADE_PREVIEW = [
  'aidlc upgrade: source kit_version=0.2.0, installed mode=assisted',
  '  1 to add, 2 to replace, 230 unchanged (project-owned files untouched)',
  '',
  '  ADD      aidlc/standards.md',
  '  REPLACE  aidlc/process-flow.md',
  '  REPLACE  aidlc/core/gates.yml',
  '  CONFIG   add [orchestration] engine to aidlc/aidlc.config.toml',
  '  CONFIG   add [review] model_tier to aidlc/aidlc.config.toml',
  '  IGNORE   add aidlc/prompt/sessions/ to .gitignore',
  '',
  '  note: [review].reviewer is a legacy key; use [review].runner',
  '',
  'Dry run — nothing changed. Re-run with --apply to perform the upgrade.',
].join('\n')

test('upgrade preview: adds, replaces, config and ignore edits, the installed mode and notes', () => {
  const plan = parseUpgradePreview(UPGRADE_PREVIEW, { workspace: '/w', profile: 'standard', mode: 'unknown' })
  valid(plan)
  assert.equal(plan.kind, 'upgrade')
  assert.equal(plan.mode, 'assisted', 'the mode comes from the kit')
  assert.deepEqual(plan.files, [
    { path: 'aidlc/standards.md', action: 'create' },
    { path: 'aidlc/process-flow.md', action: 'update' },
    { path: 'aidlc/core/gates.yml', action: 'update' },
    { path: 'aidlc/aidlc.config.toml', action: 'update' },
    { path: '.gitignore', action: 'update' },
  ])
  assert.equal(plan.count, 5)
  assert.ok(plan.notes.includes('Kit version 0.2.0.'))
  assert.ok(plan.notes.some(note => note.includes('[orchestration] engine')))
  assert.ok(plan.notes.some(note => note.includes('aidlc/prompt/sessions/ to .gitignore')))
  assert.ok(plan.notes.some(note => note.includes('legacy key')))
})

test('upgrade preview with nothing to do', () => {
  const plan = parseUpgradePreview('aidlc upgrade: source kit_version=0.2.0\n  0 to add, 0 to replace, 233 unchanged (project-owned files untouched)\n\nDry run — nothing changed.', { workspace: '/w', profile: 'minimal', mode: 'governance' })
  valid(plan)
  assert.equal(plan.count, 0)
  assert.deepEqual(plan.files, [])
  assert.equal(plan.mode, 'governance')
  assert.ok(plan.notes.some(note => /already match/u.test(note)))
})
