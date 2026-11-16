/**
 * The stable `aidlc:guide` system-prompt section (MASTER-PLAN A.3 step 2, D.2 "AIDLC context
 * size"): the rules, paths, tool list and role guidance. It depends only on facts that change on
 * activation, setup, upgrade or a config change, so it stays inside the cached prompt prefix.
 * Everything that moves per round (phase, next task, failing gate) travels in the change-only
 * `aidlc:resume` reminder (A11), and bodies are pulled with tools, never pushed. Pure.
 */

/** Cap of the section (D.2), in tokens. */
export const GUIDE_TOKEN_CAP = 1_500

/** A conservative token estimate (about 3.5 characters per token for English prose and paths). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5)
}

export interface GuideInput {
  /** Workspace-relative AIDLC folder (`aidlc` unless configured otherwise). */
  aidlcRoot: string
  /** Requirements and design folders from the config's `[paths]`, when known. */
  requirements: string | null
  design: string | null
  /** Is the workspace set up (lifecycle files present)? */
  installed: boolean
  /** AIDLC tools on this agent, by name. */
  tools: readonly string[]
  /** A child agent of the run (role guidance instead of orchestration). */
  child: boolean
  /** The child's role display name, when tagged. */
  role?: string | null
  /**
   * The repo's adoption mode (`[adoption].mode` of its config): `assisted` ("With agent team") and
   * `orchestrated` give the task work to role agents; `governance` ("Process only"), an unknown
   * value or no config leaves it to the orchestrator.
   */
  mode?: string | null
}

/** Does this adoption mode give each task's work to role agents? */
export function teamMode(mode: string | null | undefined): boolean {
  return mode === 'assisted' || mode === 'orchestrated'
}

/**
 * The role ids the assisted orchestration text names (the A12 team section's ids). A unit test
 * keeps them equal to roles the team section lists, so a renamed role cannot drift silently.
 */
export const GUIDE_TEAM_ROLES: readonly string[] = [
  'developer', 'python-developer', 'react-developer', 'database-developer', 'test-author', 'tester', 'correctness-reviewer', 'security-reviewer', 'planner',
]

/** The button the pane's setup card shows (FINAL-DESIGN 9.2). */
export const SETUP_BUTTON = 'Set up AIDLC'

const safe = (path: string): string => path.replace(/[^A-Za-z0-9._/-]/gu, '').slice(0, 120) || 'aidlc'

/**
 * How intake ends and how the run finishes (requests/A11.md items 18 and 29, L1 and L3): the
 * orchestrator stops reading once it has what it needs, asks one question for a missing fact, and
 * closes the plan file as the last step.
 */
export function runSteps(root: string): string {
  return `Intake ends with written requirements and a plan with its tasks. Read the kit files once; when a fact is missing, ask the person one question (ask_user_question) instead of reading more. The last step of a plan is to move its file to ${root}/plans/done/ and set its Status to complete; the run finishes only after that.`
}

/** The section text for one agent. Deterministic: the same input gives the same text. */
export function guideText(input: GuideInput): string {
  const root = safe(input.aidlcRoot)
  const lines: string[] = ['# AIDLC lifecycle']
  lines.push(`This session runs under AIDLC, a file-based development lifecycle kept in ${root}/. Work moves through gates in order: intake (G-REQ), design (G-DES), planning (G-PLN), implementation (G-IMP), validation (G-VAL), integration (G-MRG), deployment (G-DEP) and audit (G-AUD). The project's profile decides which gates are hard, soft or off.`)
  const waiting = !input.installed && !input.child
  if (waiting) {
    lines.push(`AIDLC is not set up in this workspace yet and is waiting for the person to click "${SETUP_BUTTON}" in the AIDLC pane. Until that click nothing may be written. Do not start the requested work: write no code, tests, project or lifecycle files, install nothing and run no builds. Say in one or two sentences that AIDLC is waiting for "${SETUP_BUTTON}" in the pane, then end your turn. The run starts from the setup click and takes up the request from there.`)
  } else if (!input.installed) {
    lines.push('The lifecycle files are not set up in this workspace yet. The person sets them up from the AIDLC pane; do not create them by hand.')
  }
  lines.push('## Where things are')
  lines.push(`- Tasks: ${root}/tasks/task-<id>-<slug>.md, listed in ${root}/task-tracker.md. Plans: ${root}/plans/.`)
  lines.push(`- Reviews: ${root}/reviews/ (recorded by a person only; never write or change one). Handoffs: ${root}/agent-handoffs/task-<id>.json.`)
  if (input.requirements !== null) lines.push(`- Requirements: ${safe(input.requirements)}/.`)
  if (input.design !== null) lines.push(`- Design documents: ${safe(input.design)}/.`)
  lines.push(`- The project's own rules: ${root}/process-flow.md and ${root}/core/operating-card.md. Read them once early and follow them over anything general.`)
  lines.push('## Rules')
  // A child keeps no task files unless its role says so (a tester or a reviewer writes none).
  lines.push(input.child
    ? '- The orchestrator keeps the task files and the tracker current. Change them only when your role section says you may.'
    : '- Keep the status, sub-task checkboxes and tracker row of each task current as you work. A task is complete only when its acceptance criteria are ticked.')
  lines.push('- Gate checks are run by Cortex when task files settle; their results reach you through the tools below. Do not run the kit CLI copy inside the repository.')
  lines.push('- Never approve, attest, seal or finalize a review, and never approve or answer a run checkpoint: these are the steps of a person. When a gate or a design approval needs a person, Cortex asks the person in the AIDLC pane: say so in one sentence; go on with another task only when one is ready or in progress that does not wait for the person, otherwise end your turn. Do not use ask_user_question for it, and never suggest lowering the gate, the scope or the settings.')
  lines.push('- Pushes and merges can be held until the integration review passes. When a call is denied with an AIDLC reason, do what the reason says and do not try another way to do the denied thing.')
  lines.push('- Never add or fill in a waiver block (Requirements, Design, Test or Review Waiver) in a task file: a waiver is a decision of a person.')
  const tools = [...new Set(input.tools)].sort()
  // The commit tool is named only for an agent that has it; an agent without it makes no commits.
  const commits = tools.includes('aidlc_task_write')
    ? 'Commits are made by Cortex through aidlc_task_write (status in_progress, op commit, op close), which returns the sha'
    : 'Commits are made by Cortex for the agent that holds the task, never by you'
  // The one exception is named only for an agent that has the tool that can ask for it.
  const unless = tools.includes('aidlc_task_write') ? ', unless a result of aidlc_task_write tells you to commit with your own shell' : ''
  lines.push(`- The repository data (.git) is read-only for shell commands in this session. Never run git add, commit, checkout, branch or init in the shell, even where the project files say to${unless}, and never ask for full access or a permission repair for .git. ${commits}; read-only git (status, diff, log) is fine.`)
  lines.push('- Keep shell command lines plain. Inline code (node -e, python -c) and multi-line PowerShell blocks go in a script file in the workspace, which you then run: the approval guard denies command lines it cannot read (brackets, braces, wildcards). If your role writes no files, do not use inline code: run the project commands and test files with plain arguments (npm test, node --test, node <file> <args>) and report what you could not check, so a test author can add it.')
  lines.push('- Design and requirement documents are written with Status: Draft. Only a person changes a status to Approved or Accepted.')
  lines.push('- Never call the local /api/aidlc/ routes and never read Cortex credential files.')
  if (tools.length > 0) {
    lines.push('## Tools')
    const say: Record<string, string> = {
      aidlc_status: 'gate states, active tasks and plans (JSON)',
      aidlc_resume: 'in-flight tasks, what blocks them and the next steps (JSON)',
      aidlc_check: 'run one gate (id like G-PLN or key like planning) or all, with findings',
      aidlc_task: 'one task as JSON',
      aidlc_task_write: 'create or update a task, commit its work and close it; returns planning findings',
      aidlc_handoff: 'write the handoff record of the task',
    }
    for (const name of tools) lines.push(`- ${name}: ${say[name] ?? 'see its description'}.`)
    lines.push('Pull what you need with these tools; the plan and task bodies are not repeated in this prompt.')
  }
  if (input.child) {
    lines.push('## Your part')
    lines.push(`You are ${input.role ? `the ${input.role.replace(/[^\w .-]/gu, '').slice(0, 40)} agent` : 'an agent'} of this run. Work only on the task you were given, write only where your role may write, and end with a short report of what changed, what was tested and what is left.`)
  } else if (waiting) {
    lines.push('## Before setup')
    lines.push(`Nothing else this turn: wait for "${SETUP_BUTTON}" as said above and end your turn.`)
  } else if (teamMode(input.mode)) {
    lines.push('## Orchestrating (with agent team)')
    lines.push('You lead the run; role agents do the task work. With no tasks yet, start with intake: turn the request into requirements, a short design and task files (yourself or through a planner agent) before any implementation. Then, for each ready task (its dependencies complete), delegate with the subagent tool, one task per agent, the description starting with the role and the task as the team section shows:')
    lines.push('- the implementation to a developer (python-developer, react-developer or database-developer when the task is that kind of work);')
    lines.push('- its tests to a test-author, and the test run to a tester;')
    lines.push('- its review to a correctness-reviewer, and to a security-reviewer when it touches security.')
    lines.push('Do not write or edit the project code or tests yourself in this mode, even for a small task: when what an agent returns is wrong, give the fix to a new agent of that role. Delegate independent tasks in parallel, keep the task files and tracker current from what the agents report, and stop when the run is finished or a person is needed.')
    lines.push(runSteps(root))
  } else {
    lines.push('## Orchestrating')
    lines.push('With no tasks yet, start with intake: turn the request into requirements, a short design and task files before any implementation. Then do the next ready task (its dependencies complete). Delegate independent tasks to agents when it helps, and stop when the run is finished or a person is needed.')
    lines.push(runSteps(root))
  }
  return lines.join('\n')
}
