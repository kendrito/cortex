/**
 * Fixture workspaces as path -> text maps (workspace-relative), for the in-memory file system or
 * for writing into a temporary folder. `generalWorkspace` is the export v2 plan of the mockup's
 * general scenario (tasks 41 to 46 in two milestones, nine requirements, two review records, one
 * handoff, a done task outside the plan and a standalone task missing from the tracker), written
 * the way the kit's templates write them. `generalKit` is kit output shaped exactly like the
 * recorded real output in `recorded/kit/` for that workspace. `syntheticWorkspace(n)` is an
 * n-task plan for the benchmark.
 */

import type { GateCheck, KitResume, KitStatus, Timed } from '../../../src/snapshot/index.js'
import { readCheck, readResume, readStatus, gateChecks } from '../../../src/snapshot/index.js'
import type { GateKey } from '../../../src/contract/index.js'

export const ROOT = 'C:/work/invoices'
export const AT = '2026-11-13T14:02:00.000Z'
export const KIT_AT = '2026-11-13T14:01:00.000Z'
export const TODAY = '2026-11-13'

export const CONFIG = `# AIDLC Configuration (trimmed copy of the kit's template)
schema_version = 1
kit_version = "0.2.0"
profile = "standard"

[project]
name        = "invoices"
type = "brownfield"

[paths]
source = ["src/"]
tests = ["tests/"]
requirements = "docs/requirements/"   # REQ entries live here
design_hld   = "docs/design/hld/"
design_lld   = "docs/design/lld/"
adrs         = "docs/architecture/"
rtm         = "docs/verification/RTM.md"
aidlc_root = "aidlc/"

[identifiers]
req_id_format  = 'REQ-\\d{3}'  # [auto→profile:standard]
task_id_format = 'task-\\d+-[a-z0-9-]+'

[gates]
intake         = "hard"   # G-REQ [auto→profile:standard]
design         = "soft"   # G-DES
planning       = "hard"
implementation = "hard"
validation     = "soft"
integration    = "hard"
deployment     = "soft"
audit          = "auto"

[artifacts]
review = "optional"

[review]
human_required_gates = []
design_precondition = "record"

[prompt_log]
redact_patterns = [
  'sk-[a-zA-Z0-9]{40,}',        # API keys
  'AKIA[0-9A-Z]{16}',           # access key ids
]

[adoption]
mode = "assisted"
`

export const PLAN = `# Implementation Plan: Export v2

## Status:
<!--
Allowed values:
  draft
  active
-->
active

## Overview
<!-- 2-3 sentence summary -->
Ship the v2 invoice export: schema, streaming writer, backfill, rate limits, audit log and rollout.

Second paragraph is not part of the overview.

## Motivation
- Large exports run out of memory.

## Requirements Covered
- REQ-001

## Design References
- docs/design/hld/export-pipeline.md

## Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Format | Parquet | Columnar |

## Task Breakdown

| Task | Title | Phase | Priority | Complexity | Status | Dependencies |
|------|-------|-------|----------|------------|--------|--------------|
| 41 | Define export schema v2 | 1 | High | Medium | \`review\` | None |
| 42 | Streaming writer for CSV and Parquet | 1 | High | High | \`in_progress\` | 41 |
| 43 | Resumable backfill job | 1 | High | Medium | \`in_progress\` | None |
| 44 | Rate-limit the export API | 2 | Medium | Low | \`pending\` | None |
| 45 | Audit log for downloads | 2 | Medium | Medium | \`pending\` | 42 |
| 46 | Rollout runbook and feature flag | 2 | Low | Low | \`pending\` | 42, 45 |

## Milestones
<!--
| Milestone | Due | Tasks |
|-----------|-----|-------|
| <Name> | YYYY-MM-DD | NN, NN |
-->

| Milestone | Due | Tasks |
|-----------|-----|-------|
| Wave 1 | 2026-11-12 | 41, 42, 43 |
| Wave 2 | 2026-11-20 | 44, 45, 46 |

## Execution Order & Dependencies

\`\`\`
Task 41 ──── Task 42 ──── Task 45
\`\`\`

## Swarm Schedule
Not applicable

## Impact Summary

| Metric | Count |
|--------|-------|
| New files | ~12 |

## Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| Memory | Low | High | Stream |

## Resolved Decisions

| # | Question | Decision |
|---|----------|----------|
| 1 | Format | Parquet |
`

interface TaskSpec {
  id: number; slug: string; title: string; status: string; reqs: string[]; deps: number[]
  subs: [string, number, number][]; accept: [number, number]; scope?: string; type?: string
}

export const TASK_SPECS: TaskSpec[] = [
  { id: 41, slug: 'define-export-schema', title: 'Define export schema v2', status: 'review', reqs: ['REQ-001', 'REQ-002'], deps: [], subs: [['Column map from v1', 3, 3], ['Decimal serializer', 2, 2]], accept: [2, 3] },
  { id: 42, slug: 'streaming-writer', title: 'Streaming writer for CSV and Parquet', status: 'in_progress (2026-11-13)', reqs: ['REQ-003', 'REQ-004'], deps: [41], subs: [['Row-group writer', 1, 3], ['CSV and Parquet parity test', 0, 2], ['Memory ceiling test', 0, 1]], accept: [0, 3] },
  { id: 43, slug: 'resumable-backfill', title: 'Resumable backfill job', status: 'in_progress (2026-11-12)', reqs: ['REQ-005'], deps: [], subs: [['Cursor table migration', 2, 2], ['Resume after crash', 1, 3]], accept: [0, 3], type: 'Infrastructure' },
  { id: 44, slug: 'rate-limit-export-api', title: 'Rate-limit the export API', status: 'pending', reqs: ['REQ-006'], deps: [], subs: [['Token bucket per account', 0, 2], ['429 response contract', 0, 2]], accept: [0, 3] },
  { id: 45, slug: 'audit-log-downloads', title: 'Audit log for downloads', status: 'pending', reqs: ['REQ-007', 'REQ-008'], deps: [42], subs: [['audit_entries model', 0, 2], ['Retention job', 0, 2], ['Download hook', 0, 1]], accept: [0, 3] },
  { id: 46, slug: 'rollout-runbook-flag', title: 'Rollout runbook and feature flag', status: 'pending', reqs: ['REQ-009'], deps: [42, 45], subs: [['Flag wiring', 0, 1], ['Runbook', 0, 2]], accept: [0, 3], scope: 'Trivial' },
  { id: 47, slug: 'fix-csv-quoting', title: 'Fix CSV quoting of semicolons', status: 'pending', reqs: ['REQ-004'], deps: [], subs: [], accept: [0, 2], type: 'Bug Fix' },
]

const box = (done: number, total: number): string => Array.from({ length: total }, (_, i) => `- [${i < done ? 'x' : ' '}] criterion ${String(i + 1)}`).join('\n')

/** A task file in the kit template's shape (comments included, the way `init` writes them). */
export function taskFile(spec: TaskSpec): string {
  const subs = spec.subs.map(([title, done, total], i) => `### Sub-Task ${String(spec.id)}.${String(i + 1)} \u2014 ${title}

**File(s):** \`src/export/part${String(i + 1)}.py\`

**Acceptance criteria:**
${box(done, total)}
`).join('\n')
  return `# Task ${String(spec.id)}: ${spec.title}

## Type
<!-- One of: Feature | Bug Fix | Infrastructure | Refactor | Hotfix | Documentation -->
${spec.type ?? 'Feature'}

## Status:
${spec.status}
<!--
Allowed values:
  pending
  in_progress (YYYY-MM-DD)
-->

## User Story
As an operator, I want this so that exports work.

## Priority:
<!-- One of: P0 Critical | High | Medium | Low -->
High

## Complexity:
Medium

## Phase:
1

## Scope Classification
<!-- One of: Trivial | Standard | Architectural -->
${spec.scope ?? 'Standard'}

## Requirements
<!--
List the REQ-IDs this task satisfies, e.g. REQ-999.
-->
${spec.reqs.map(id => `- ${id}`).join('\n')}

## Design References
<!-- Cite HLD/LLD/ADR paths -->
- \`docs/design/hld/export-pipeline.md#task-${String(spec.id)}\`

## Implementation Plan

${subs}
## Dependencies
<!-- Upstream task IDs OR \`None\`, e.g. Task 999 -->
${spec.deps.length === 0 ? '- None' : spec.deps.map(id => `- Task ${String(id)}`).join('\n')}

## Testing

### Verification Commands
\`\`\`bash
# Commands that confirm acceptance criteria are met
python -m pytest tests/export -v
\`\`\`

## Risks
- None foreseen

## Acceptance Criteria
${box(spec.accept[0], spec.accept[1])}

<!--
## Deviations:

| Declared | Disposition | Notes |
-->
`
}

export const DONE_TASK = `# Task 40: Export v1 cleanup

## Type
Refactor

## Status:
complete (commit 1f3a9c2, 2026-11-01)

## Scope Classification
Trivial

## Requirements
- REQ-001

## Dependencies
- None

## Acceptance Criteria
- [x] Old exporter removed
`

export const TRACKER = `# Task Tracker

## In Flight

### Export v2 — Tasks 41–46

**Wave 1**
- [ ] Task 41 — Define export schema v2
- [ ] Task 42 — Streaming writer for CSV and Parquet
- [ ] Task 43 — Resumable backfill job

**Wave 2**
- [ ] Task 44 — Rate-limit the export API
- [ ] Task 45 — Audit log for downloads
- [ ] Task 46 — Rollout runbook and feature flag

## Standalone Tasks

<!-- Tasks that don't belong to a multi-task plan -->

---

## Completed

- [x] Task 40 — Export v1 cleanup (commit 1f3a9c2)
`

export const REQUIREMENTS = `# Export requirements

<!--
### REQ-999: A commented-out example is not a requirement
-->

### REQ-001: Export schema v2 keeps every v1 column, in the same order

**Status:** Approved

The system SHALL keep every v1 column.

### REQ-002: Amounts serialize as decimal strings, never as floats
### REQ-003: Exports above one million rows stream without loading into memory
### REQ-004: CSV and Parquet exports contain identical row sets
### REQ-005: A backfill resumes from the last committed cursor after a crash
### REQ-006 — The export API allows 10 requests per minute per account
### REQ-007: Every export download writes an audit entry
### REQ-008: Audit entries are kept for 400 days

Mentions REQ-001 in prose are not definitions.
`

export const REQUIREMENTS_2 = `## REQ-009: Rollout is controlled by the invoice_export_v2 flag
`

const review = (verdict: string, gate: string, task: number, sealedAt: string, mode: string): string => `## Verdict:
<!-- APPROVE | REQUEST_CHANGES | BLOCK -->
${verdict}

## Task:
aidlc/tasks/task-${String(task)}.md

## Gate:
${gate}

## Scope Reviewed
- Files: src/export

## Findings
- None.

## Checks Performed
- schema

## Reviewer
- mode: ${mode}
- harness: generic
- model: some-model
- session_id: s-1

<!-- aidlc-seal
head_sha: 1f3a9c2aaaa
diff_sha256: abc
body_sha256: def
sealed_at: ${sealedAt}
session_id: s-1
model: some-model
-->
`

export const REVIEW_41 = review('APPROVE', 'implementation', 41, '2026-11-13T13:55:00Z', 'headless')
export const REVIEW_43 = review('REQUEST_CHANGES', 'design', 43, '2026-11-13T13:20:00+00:00', 'human')
/** A record written by `review init` and not finalized yet: placeholders in the seal. */
export const REVIEW_42_UNSEALED = `## Verdict:
APPROVE

## Reviewer
- mode: human

<!-- aidlc-seal
head_sha: <filled by the CLI>
body_sha256: <filled by the CLI>
sealed_at: <filled by the CLI>
-->
`

/** A handoff whose agent name is a product name: the pane must not show it. */
export const HANDOFF_41 = JSON.stringify({
  schema_version: 1, task_id: 41, task_file: 'aidlc/tasks/task-41-define-export-schema.md',
  agent: { name: 'Claude Code', model: 'm', role: 'python-developer', adapter: 'generic', session_id: '' },
  started_at: '2026-11-13T12:00:00Z', completed_at: '2026-11-13T12:30:00Z',
  commits: [{ sha: 'abc1234', summary: 'Task 41: schema' }, { sha: 'abc1235', summary: 'Task 41: tests' }],
  tests_run: { commands: [{ command: 'python -m pytest', passed: 10, failed: 1, skipped: 1, exit_code: 1 }] },
}, null, 2)

export const HANDOFF_43_YAML = `schema_version: 1
task_id: 43
agent:
  name: generic agent
  role: database-developer   # role id
  adapter: generic
commits:
  - sha: abc1234567890
    summary: "Task 43: migration"
tests_run:
  commands:
    - command: python -m pytest
      passed: 4
      failed: 0
      skipped: 2
`

export const taskPath = (spec: TaskSpec): string => `aidlc/tasks/task-${String(spec.id)}-${spec.slug}.md`

/** The general workspace (workspace-relative paths). */
export function generalWorkspace(): Record<string, string> {
  const files: Record<string, string> = {
    'aidlc/aidlc.config.toml': CONFIG,
    'aidlc/plans/plan-export-v2.md': PLAN,
    'aidlc/plans/plan-old-draft.md': '# Implementation Plan: Old draft\n\n## Status:\ndraft\n\n## Task Breakdown\n\n| Task | Title |\n|---|---|\n| 44 | x |\n',
    'aidlc/plans/done/plan-export-v1.md': '# Implementation Plan: Export v1\n\n## Status:\ncomplete (2026-11-01)\n\n## Task Breakdown\n\n| Task | Title |\n|---|---|\n| 40 | cleanup |\n',
    'aidlc/tasks/done/task-40-export-v1-cleanup.md': DONE_TASK,
    'aidlc/tasks/.gitkeep': '',
    'aidlc/tasks/README.md': 'not a task',
    'aidlc/task-tracker.md': TRACKER,
    'aidlc/reviews/review-41-implementation.md': REVIEW_41,
    'aidlc/reviews/review-43-design.md': REVIEW_43,
    'aidlc/reviews/review-42-design.md': REVIEW_42_UNSEALED,
    'aidlc/agent-handoffs/task-41.json': HANDOFF_41,
    'aidlc/agent-handoffs/task-43.yml': HANDOFF_43_YAML,
    'docs/requirements/export.md': REQUIREMENTS,
    'docs/requirements/rollout/flags.md': REQUIREMENTS_2,
  }
  for (const spec of TASK_SPECS) files[taskPath(spec)] = taskFile(spec)
  // Task 42 is written the way a Windows editor writes it: byte order mark and CRLF line ends.
  const spec42 = TASK_SPECS.find(spec => spec.id === 42)!
  files[taskPath(spec42)] = `\ufeff${taskFile(spec42).replace(/\n/gu, '\r\n')}`
  return files
}

/** Prefix workspace-relative paths with the root, for the in-memory file system. */
export function rooted(files: Record<string, string>, root = ROOT): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [path, text] of Object.entries(files)) out[`${root}/${path}`] = text
  return out
}

/** `status --format json` for the general workspace, in the kit's own shape. */
export function generalStatusJson(): unknown {
  return {
    schema_version: 1, profile: 'standard', as_of: TODAY,
    gates: { 'G-REQ': 'hard', 'G-DES': 'soft', 'G-PLN': 'hard', 'G-IMP': 'hard', 'G-VAL': 'soft', 'G-MRG': 'hard', 'G-DEP': 'soft', 'G-AUD': 'hard' },
    active_tasks: TASK_SPECS.map(spec => ({ id: spec.id, file: `task-${String(spec.id)}-${spec.slug}.md`, status: spec.status, awaiting_design_approval: spec.id === 42 })),
    oldest_in_progress: { id: 43, file: 'task-43-resumable-backfill.md', since: '2026-11-12', age_days: 1 },
    undated_in_progress: [],
    active_plans: [{ file: 'plan-export-v2.md', members: 6, complete: 0, milestones: [
      { name: 'Wave 1', due: '2026-11-12', tasks: [41, 42, 43], complete: 0, members: 3, overdue: true },
      { name: 'Wave 2', due: '2026-11-20', tasks: [44, 45, 46], complete: 0, members: 3, overdue: false },
    ] }],
    active_runs: [], done_task_count: 1, tracker_missing_rows: [47],
  }
}

/** `resume --json`: task 42 waits on a human design approval; one run waits on a question. */
export function generalResumeJson(): unknown {
  return {
    next: { agent: [], human: ['python aidlc/cli review approve --task 42 --gate design', 'python aidlc/cli run answer run-7 pick-format --choice <option>'] },
    next_milestone: { complete: 0, due: '2026-11-12', members: 3, name: 'Wave 1', plan: 'plan-export-v2.md' },
    profile: 'standard',
    runs: [{
      id: 'run-7', workflow: 'implement-and-repair@1.1.0', state: 'paused', engine: 'aidlc', active: true, waiting: 'question',
      nodes: [{ node: 'pick-format', kind: 'question', command: 'python aidlc/cli run answer run-7 pick-format --choice <option>', question: 'Which format should Claude Code write first?', options: ['Parquet', 'CSV'] }],
      resume: null, detail: '',
    }],
    schema_version: 1,
    tasks: [
      { id: 41, file: 'aidlc/tasks/task-41-define-export-schema.md', status: 'review', title: 'Define export schema v2', blocking: null, last_review: { gate: 'implementation', verdict: 'APPROVE', head: '1f3a9c2', sealed_at: '2026-11-13T13:55:00Z' } },
      {
        id: 42, file: 'aidlc/tasks/task-42-streaming-writer.md', status: 'in_progress (2026-11-13)', title: '',
        blocking: { design_approval: true, gate: 'planning', location: 'aidlc/tasks/task-42-streaming-writer.md', message: 'task 42 is in_progress but its design is not approved (no sealed human design record) (a human\'s step: see Next)' },
        last_review: null,
      },
      { id: 43, file: 'aidlc/tasks/task-43-resumable-backfill.md', status: 'in_progress (2026-11-12)', title: 'Resumable backfill job', blocking: null, last_review: null },
    ],
    uncommitted: [{ path: 'aidlc/tasks/task-42-streaming-writer.md', status: 'M' }, { path: 'aidlc/task-tracker.md', status: 'M' }],
  }
}

/** `check --format json` for the general workspace. */
export function generalCheckJson(): unknown {
  const gate = (key: string, state: string, status: string, findings: { level: string; message: string; location: string | null }[]) => ({
    gate: key, state, status,
    errors: findings.filter(f => f.level === 'error').length, warnings: findings.filter(f => f.level === 'warning').length,
    infos: findings.filter(f => f.level === 'info').length, findings,
  })
  return {
    schema_version: 1, profile: 'standard', result: 'failed',
    gates: [
      gate('intake', 'hard', 'PASS', [{ level: 'info', message: '9 REQ-IDs indexed', location: null }]),
      gate('design', 'soft', 'WARN', [{ level: 'error', message: 'design ref does not resolve: docs/design/hld/export-pipeline.md#task-44', location: 'aidlc/tasks/task-44-rate-limit-export-api.md' }]),
      gate('planning', 'hard', 'FAIL', [{ level: 'error', message: 'task 42 is in_progress but its design is not approved \u2014 a human approves it with: ! python aidlc/cli review approve --task 42 --gate design', location: 'aidlc/tasks/task-42-streaming-writer.md' }]),
      gate('implementation', 'hard', 'FAIL', [
        { level: 'error', message: 'test_cursor_resume: expected cursor 18400, got 18000. tests/backfill/test_cursor.py:88', location: 'aidlc/tasks/task-43-resumable-backfill.md:12' },
        { level: 'info', message: '1 kit-owned test file(s) under aidlc/ skipped', location: 'aidlc/examples/reference-stack/tests/test_api.py' },
      ]),
      gate('validation', 'soft', 'WARN', [
        { level: 'error', message: 'REQ REQ-005: a tagged test failed \u2014 tests/backfill/test_cursor.py::test_resume', location: 'tests/backfill/test_cursor.py' },
        { level: 'warning', message: 'REQ REQ-006 not run: no tagged test passed in the results \u2014 tests/api/test_limits.py (absent)', location: 'tests/api/test_limits.py' },
        { level: 'error', message: 'REQ REQ-009 has no verifying test (no test file contains `Verifies: REQ-009`)', location: null },
        { level: 'info', message: '6 REQs covered by passing tests (results: build/junit.xml)', location: null },
      ]),
      gate('integration', 'hard', 'PASS', [{ level: 'info', message: 'CI green-ness and human approval remain delegated to host CI / branch protection; see adapters/claude-code/README.md', location: null }]),
      gate('deployment', 'soft', 'PASS', []),
      gate('audit', 'hard', 'FAIL', [{ level: 'error', message: 'rtm artifact is required but neither docs/verification/RTM.md nor docs/verification/RTM-waivers.md exists', location: 'docs/verification/RTM.md' }]),
    ],
  }
}

export interface GeneralKit { status: Timed<KitStatus>; resume: Timed<KitResume>; checks: Partial<Record<GateKey, GateCheck>> }

export function generalKit(): GeneralKit {
  return {
    status: { value: readStatus(generalStatusJson())!, at: KIT_AT },
    resume: { value: readResume(generalResumeJson())!, at: KIT_AT },
    checks: gateChecks(readCheck(generalCheckJson())!, '2026-11-13T13:58:00.000Z', '1f3a9c2'),
  }
}

/** An n-task plan with requirements, a tracker and reviews (benchmark and scale tests). */
export function syntheticWorkspace(n: number): Record<string, string> {
  const specs: TaskSpec[] = Array.from({ length: n }, (_, i): TaskSpec => ({
    id: 100 + i, slug: `task-number-${String(i)}`, title: `Synthetic task ${String(i)}`,
    status: i % 4 === 0 ? 'review' : i % 4 === 1 ? 'in_progress (2026-11-12)' : 'pending',
    reqs: [`REQ-${String(100 + (i % 90)).padStart(3, '0')}`], deps: i > 0 && i % 3 === 0 ? [100 + i - 1] : [],
    subs: [['First part', 1, 3], ['Second part', 0, 2]], accept: [1, 3],
  }))
  const rows = specs.map(spec => `| ${String(spec.id)} | ${spec.title} | 1 | High | Low | \`pending\` | ${spec.deps.length === 0 ? 'None' : spec.deps.join(', ')} |`).join('\n')
  const files: Record<string, string> = {
    'aidlc/aidlc.config.toml': CONFIG,
    'aidlc/plans/plan-synthetic.md': `# Implementation Plan: Synthetic\n\n## Status:\nactive\n\n## Task Breakdown\n\n| Task | Title | Phase | Priority | Complexity | Status | Dependencies |\n|---|---|---|---|---|---|---|\n${rows}\n\n## Milestones\n\n| Milestone | Due | Tasks |\n|---|---|---|\n| All | 2026-12-01 | ${specs.map(spec => String(spec.id)).join(', ')} |\n`,
    'aidlc/task-tracker.md': `# Task Tracker\n\n${specs.map(spec => `- [ ] Task ${String(spec.id)} — ${spec.title}`).join('\n')}\n`,
    'docs/requirements/all.md': Array.from({ length: 90 }, (_, i) => `### REQ-${String(100 + i).padStart(3, '0')}: Requirement ${String(i)}\n`).join('\n'),
  }
  for (const spec of specs) {
    files[`aidlc/tasks/task-${String(spec.id)}-${spec.slug}.md`] = taskFile(spec)
    if (spec.id % 5 === 0) files[`aidlc/reviews/review-${String(spec.id)}-implementation.md`] = REVIEW_41
  }
  return files
}
