/** Browser plugin for durable workflow-run Conversation Nodes and the Workflows sidebar, including its first-run reveal. */

import type { Context as ClientContext } from '@cortex/cordis'
import type { SessionTarget } from '@cortex/api-session-controller/client'
import type {} from '@cortex/client-locale/client'
import type {} from '@cortex/client-ui-chat/client'
import type {} from '@cortex/client-ui-conversation/client'
import type {} from '@cortex/client-ui-renderer/client'
import type {} from '@cortex/client-ui-session/client'
import type {} from '@cortex/client-ui-sidebar-right/client'
import type {} from '@cortex/client-ui-workspace/client'
import type {} from '@cortex/api-job-controller/client'
import { watchFirstWorkflowRun } from './auto-open.ts'
import { WorkflowsSidebar, type WorkflowsSidebarInjected } from './WorkflowsSidebar.tsx'
import { WorkflowRunPanel, type WorkflowRunInjected } from './WorkflowRunPanel.tsx'
import { dictionary, NS, type WorkflowRunKey } from './locales.ts'
import { workflowRunDefinition } from './workflow-definition.ts'

declare module '@cortex/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Durable workflow-run node and sidebar copy. */
    workflowRun: WorkflowRunKey
  }
}

/** The Workflows sidebar tab type's implementation identity. */
const SIDEBAR_ID = '@cortex/client-ui-workflow-run/sidebar'

/** Tab kind opened by the sidebar guide card. */
const SIDEBAR_KIND = 'workflows'

/** Required services for Definitions, keyed renderers, the sidebar page, navigation, and copy. */
export const inject = [
  'uiConversation', 'uiWorkspace', 'sidebarRight', 'sidebarRightTabs', 'slots', 'sessions', 'locale',
]

/**
 * Bridge the optional client jobs service into one stable face. A composition
 * without background jobs keeps the sidebar, which then reads no job liveness.
 * @param ctx - plugin context.
 * @returns the sidebar's job-liveness face.
 */
function workflowJobs(ctx: ClientContext): WorkflowsSidebarInjected {
  let jobs: ClientContext['jobs'] | undefined
  const listeners = new Set<() => void>()
  const notify = (): void => { for (const listener of listeners) listener() }
  ctx.inject(['jobs'], (scope: ClientContext) => {
    scope.effect(() => {
      jobs = scope.jobs
      const unsubscribe = scope.jobs.state.subscribe(notify)
      notify()
      return () => {
        unsubscribe()
        jobs = undefined
        notify()
      }
    }, 'ui-workflow-run: background workflow liveness')
  })
  return {
    hooks: {
      jobs: {
        getSnapshot: () => jobs?.state.getSnapshot(),
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      },
    },
    watchRows: sessionId => jobs?.watchRows(sessionId) ?? (() => {}),
  }
}

/** Register the workflow Definition, dictionary, keyed Chat renderer, and Workflows sidebar. */
export function apply(ctx: ClientContext): void {
  ctx.uiConversation.events.register(workflowRunDefinition)
  // English-only copy, registered for every built-in language (see locales.ts).
  ctx.effect(() => ctx.locale.register(NS, { zh: dictionary, en: dictionary }), 'ui-workflow-run: dictionaries')
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'workflow-run',
    locale: NS,
    inject: (): WorkflowRunInjected => ({
      openSession: (target: SessionTarget) => { ctx.uiWorkspace.openSession(target) },
    }),
  }, WorkflowRunPanel))

  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: SIDEBAR_ID,
    kind: SIDEBAR_KIND,
    priority: 'builtin',
    title: () => t('sidebar.title'),
    guide: [{
      id: SIDEBAR_KIND,
      order: 30,
      title: () => t('sidebar.title'),
      description: () => t('sidebar.guide'),
    }],
  }), 'ui-workflow-run: workflows sidebar type')
  const jobs = workflowJobs(ctx)
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: SIDEBAR_ID,
    locale: NS,
    inject: (): WorkflowsSidebarInjected => jobs,
  }, WorkflowsSidebar))

  // A started workflow is otherwise invisible until the reader finds the
  // Workflows guide, so the first run of the on-screen Session reveals the page.
  // See `watchFirstWorkflowRun` for the one-shot and never-refocus rules.
  ctx.effect(() => watchFirstWorkflowRun({
    kind: SIDEBAR_KIND,
    mounted: ctx.sidebarRight.mounted,
    openTabs: ctx.sidebarRight.openTabs,
    bindingOf: sessionId => ctx.sessions.binding(sessionId),
    retainInfo: sessionId => ctx.sessions.retainInfo(sessionId),
    open: () => { ctx.sidebarRight.openTab(SIDEBAR_KIND) },
  }), 'ui-workflow-run: first-run page opener')
}
