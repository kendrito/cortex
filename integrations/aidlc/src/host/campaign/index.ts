/**
 * Entry of the campaign host (engine binding, toolchains, build lock, campaign routes and tools):
 * package A13, wave 8 (MASTER-PLAN B.4, B.4a, B.5, B.6, E.2 A13, E.5).
 *
 * The core imports this file by its fixed path and calls `apply(ctx, registries)` once, inside a
 * child context that also injects `goals`, `subagents`, `sandbox` and `sandboxPolicy`. Behaviour is
 * added only through `registries`; the direct subscriptions are `session/event` (the person's
 * messages for detection and the typed phrases, goal-round admission for decision rounds, run,
 * detection and agent records) and `agent/disposed` (a disposed root agent gives its campaign
 * back, R2-11). A session's stored run records, where the design approval lives (R2-1), are read
 * through the host's shared `storedEvents` (internal.ts).
 *
 * A context that has none of the four services `goals`, `subagents`, `sandbox` and `sandboxPolicy`
 * (not the wave 8 child) registers nothing: a campaign could not run there. A context with at
 * least one of them registers the host; a missing service then shows as its own problem (no goal
 * moves, no role agent starts, no confined build).
 *
 * When the child is disposed (one of its services was reloaded) the registration's disposer
 * retires every run (`CampaignHost.dispose`, R2-02) and waits for the retirements (R3-01: a run
 * removes the writer lock only while the file still names it), so the next child's host is the one
 * writer.
 *
 * Not connected (N8, a recorded decision for the hand-off, requests/A13.md): of the four index
 * tiers of MASTER-PLAN B.3 only tree-sitter (tier 2) and the regex scan (tier 4) run. No
 * `LadderOptions` are passed below, so the universal-ctags hook (tier 1), the language server
 * (tier 3) and the BM25 search of `src/campaign` have no caller in the host.
 *
 * The host's own run records (the design approval, the oracle digest, the baseline, a narrowed
 * network choice, a take-over) carry a mark made with a key derived from the installation's review
 * key (marks.ts, R3-1); the key file is read by the kit module, never by this folder.
 *
 * A borderline campaign score (0.45 to 0.70) makes the one structured call on the session's model
 * through the loop's `askBorderlineWith` (L5, L7). Messages to the orchestrator (a notice to a turn
 * still running, the person's note of a request for changes) are built by the loop's one builder
 * (`hostMessage` in loop/wire.ts) over the runtime's own user-message constructor, loaded on first
 * use (`orchestratorMessage`).
 */

import { createReviewKeySource, reviewKeyFile } from '../../kit/review-key.js'
import { subprocessSpawner } from '../../kit/spawn.js'
import type { SubprocessService } from '../../kit/spawn.js'
import { summarizeWorkspace } from '../../detect/scan.js'
import type { AgentLike, Any, EventLike, SessionLike } from '../internal.js'
import { service, storedEvents } from '../internal.js'
import { startAfterCampaignStop } from '../loop/campaign-link.js'
import { askBorderlineWith } from '../loop/index.js'
import type { LoopGoals } from '../loop/ports.js'
import { hostGoals, hostMessage } from '../loop/wire.js'
import type { Registries } from '../registries.js'
import { nodeCampaignFiles } from './files.js'
import { CampaignHost } from './host.js'
import { signerFor } from './marks.js'
import type { GoalsPort, SandboxPolicyPort, SandboxPort, SubagentsPort } from './ports.js'
import { ConfinedRunner } from './spawn.js'

export { CAMPAIGN_APPROVAL_PREFIX, campaignApproval, campaignApprovalHandler, campaignApprovalId, isCampaignApproval, isCampaignView, registerCampaignApprovals } from './approval.js'
export type { CampaignApprovalHandler, CampaignDecision, CampaignDecisionResult } from './approval.js'
export { CAMPAIGN_FOLDER_DENY, CARRIED_TESTS_DENY, CONSENT_RETRY_LIMIT, CampaignHost, DESIGN_PENDING_DENY, ENGINE_OWNED_DENY, KIT_RETRY_MS, OFFLINE_SHELL_DENY, PLAN_TURNS_LIMIT, RECORDS_UNREADABLE_TEXT, RUNNER_CONFIG_DENY, TAKEOVER_NOTE, WAIVER_NOTE, consentOf, isWaiverNote, shellBuildTools } from './host.js'
export { APPROVED_NOTE, CampaignRun, LOCK_STALE_MS, ORACLE_NOTE, ROLE_DEADLINE_MS, SLOT_WAIT_CARD_MS, STALL_CARD_MS, SUITE_NOTE, approvalNote, campaignIdFor, lockHolderOf, openCampaignOnDisk, oracleDigest, termsDigest, termsOfNote } from './engine.js'
export { CONTENT_RETRY_MS, PROVIDER_BACKOFF_MS, failureKind } from './failures.js'
export { CASES_FILE, compareCases, parseCases } from '../../campaign/index.js'
export { staticFigures, staticVerdict } from './integrity.js'
export { bareNote, markNote, readMark, signerFor } from './marks.js'
export type { NoteSigner } from './marks.js'
export { CampaignGoal, DESIGN_GATE_MESSAGE, ENGINE_BLOCK, ENGINE_OWNED_BLOCKS, GATE_BLOCK, RUN_OBJECTIVE, TOOLCHAIN_BLOCK, engineHolds, engineOwned } from './goal.js'
export { ROLE_TABLE, campaignWriteScope, judgeRoleWrite, scopeGlobs } from './roles.js'
export { BuildLock, ConfinedRunner, TargetMutex, classifyRunnerFailure } from './spawn.js'
export { PROBE_ENV } from './toolchain.js'

/**
 * The `message` port of the campaign host: a host-authored notice row, or the person's own words,
 * as a user message of the runtime (the shapes the loop's messages have). Null when the runtime's
 * constructor cannot be loaded; the host then sends nothing.
 */
export async function orchestratorMessage(kind: 'notice' | 'person', text: string, summary: string): Promise<unknown> {
  try {
    const llm = await import('@cortex/llm') as Any
    if (typeof llm.createUserMessage !== 'function') return null
    return hostMessage(message => llm.createUserMessage(message), kind === 'person' ? { kind, text } : { kind, text, summary })
  } catch {
    return null
  }
}

/**
 * R3-9: whether a tool exists FOR THIS AGENT. The registry lookup is `get(name, scope?)` and a call
 * with no scope answers for the global view only; in the desktop bundle the file tools are mounted
 * by the agent preset, so they exist in the agent scope and not globally. The agent is therefore
 * always passed as the scope. A lookup that fails answers "not there".
 */
export function roleToolExists(agent: AgentLike, name: string): boolean {
  try { return (agent.ctx as Any)?.tools?.get?.(name, agent) !== undefined } catch { return false }
}

export function apply(ctx: unknown, registries: Registries): void {
  const child = ctx as Any
  // A11 item 36 (P3R3-1, P3R4-5): the campaign goal moves go through the loop's host boundary, so a
  // pause the host decides (a person's pause record, a stop) is never taken for the running turn's
  // own and the round driver stops the live turn. A block (the engine's hold) stops no turn in the
  // driver; the notice to a turn still running and the guard's deny of every target write while the
  // engine owns the units keep such a turn from translating.
  const goals: GoalsPort | null = hostGoals(child, service<LoopGoals>(child, 'goals'))
  const subagents = service<SubagentsPort>(child, 'subagents')
  const sandbox = service<SandboxPort>(child, 'sandbox')
  const sandboxPolicy = service<SandboxPolicyPort>(child, 'sandboxPolicy')
  if (goals === null && subagents === null && sandbox === null && sandboxPolicy === null) return
  const subprocess = service<SubprocessService>(child, 'subprocess')
  const spawner = subprocessSpawner(subprocess ?? { spawn: () => { throw new Error('The subprocess service is not available.') } })
  const runner = new ConfinedRunner({
    sandbox, policy: sandboxPolicy, spawner,
    ...typeof subprocess?.resolveExecutable === 'function'
      // H4-13: the second parameter of the service's resolver is the lookup environment, not a folder.
      ? { resolveExecutable: (name: string, env: Readonly<Record<string, string>>, signal?: AbortSignal) => subprocess.resolveExecutable!(name, env, signal) }
      : {},
  })
  const writableRoots = (workspace: string): readonly string[] => { try { return registries.host.writableRoots?.(workspace) ?? [] } catch { return [] } }
  const reviewKey = createReviewKeySource({ file: reviewKeyFile() })
  const host = new CampaignHost({
    host: registries.host, goals, subagents, runner,
    // R3-3: the listings treat the extra writable folders of the session as the kit runner does (no git from a `PATH` entry inside one).
    files: nodeCampaignFiles({ writableRoots }),
    // R3-9: role agents get an allow list of the file tools that exist; a lookup that fails answers
    // "not there", and without the read tool no role agent starts (never a start with a shell).
    toolExists: roleToolExists,
    // R3-1: the host marks its own run records with a key only it holds (derived from the
    // installation's review key, read at each use and never printed or logged).
    sign: signerFor(() => { const found = reviewKey(); return found.ok ? found.key : null }),
    summarize: root => summarizeWorkspace(root, { writableRoots: writableRoots(root) }),
    // R2-1: the approval is read back from the session's stored records, never from the workspace.
    events: sessionId => storedEvents(child, sessionId),
    // L5, L7: a borderline campaign score makes the one structured call on the session's model (the
    // loop's call, A11): only the prompt and the language table go out, and a yes enters the campaign.
    ask: (agent, request) => askBorderlineWith(child, agent, request),
    message: orchestratorMessage,
    // H1-01: the loop's ordinary run after a person's stop, through the one loop-campaign link.
    ordinary: (agent, why) => startAfterCampaignStop(registries.host, agent, why),
  })
  // R3-01: the disposer is awaited by the context, so the next child's host starts only after every
  // retired run has ended its writes and given its own writer lock back.
  if (typeof child?.effect === 'function') {
    child.effect(() => {
      const off = host.register(registries)
      return async () => { off(); await host.retirement() }
    }, 'aidlc campaign')
  }
  else host.register(registries)
  if (typeof child?.on === 'function') {
    child.on('session/event', (session: SessionLike, event: EventLike) => {
      try { host.onEvent(session, event) } catch (error) { registries.host.logger.warn(`campaign: ${String(error)}`) }
    })
    child.on('agent/disposed', (payload: { agent?: AgentLike } | undefined) => {
      try { if (payload?.agent !== undefined) host.agentDisposed(payload.agent) } catch (error) { registries.host.logger.warn(`campaign: ${String(error)}`) }
    })
  }
}
