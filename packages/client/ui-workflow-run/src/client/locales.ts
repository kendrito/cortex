/** `workflowRun` namespace dictionary. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'workflowRun'

/**
 * The namespace copy. Workflow surfaces ship English-only by product decision:
 * the plugin registers this one dictionary for every built-in language, so each
 * language resolves the same key set and no reader sees a bare key.
 */
export const dictionary = {
  'run.title': '{name}',
  'run.members.one': '{count} member',
  'run.members.other': '{count} members',
  'run.empty': 'No members started',
  'phase.unassigned': 'Unphased',
  'phase.empty': 'Empty phase name',
  'statusCount.running': 'Running {count}',
  'statusCount.completed': 'Completed {count}',
  'statusCount.failed': 'Failed {count}',
  'statusCount.cancelled': 'Cancelled {count}',
  'statusCount.interrupted': 'Interrupted {count}',
  'member.empty': 'Empty member name',
  'member.open': 'Open {name}',
  'status.running': 'Running',
  'status.completed': 'Completed',
  'status.failed': 'Failed',
  'status.cancelled': 'Cancelled',
  'status.interrupted': 'Interrupted',
  'sidebar.title': 'Workflows',
  'sidebar.guide': 'Live workflow runs and their agents',
  'sidebar.runs.active': '{count} running',
  'sidebar.runs.settled': '{count} runs',
  'sidebar.runs.empty': 'No runs',
  'sidebar.empty.title': 'No workflows in this session',
  'sidebar.empty.body': 'Ask the agent for a workflow on a large fan-out task — its runs and agents appear here live.',
  'sidebar.agents.one': '{count} agent',
  'sidebar.agents.other': '{count} agents',
  'sidebar.elapsed': 'Elapsed {duration}',
  'sidebar.duration.seconds': '{seconds}s',
  'sidebar.duration.minutes': '{minutes}m {seconds}s',
  'sidebar.duration.hours': '{hours}h {minutes}m',
  'sidebar.selectRun': 'Inspect workflow run {name}',
  'sidebar.phase.agents.one': '{count} agent',
  'sidebar.phase.agents.other': '{count} agents',
  'sidebar.phase.pending': 'Pending',
}

/** Union of this namespace's dictionary keys. */
export type WorkflowRunKey = keyof typeof dictionary
