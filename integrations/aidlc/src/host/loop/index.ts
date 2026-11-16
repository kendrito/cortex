/**
 * Entry of the long-running loop: package A11, wave 8 (MASTER-PLAN A.3 "Long-running loop", A.5,
 * A.8, A.8b, E.2 A11, E.5). The core imports this file by its fixed path and calls
 * `apply(ctx, registries)` once, inside the child context that also injects `goals`, `subagents`,
 * `sandbox` and `sandboxPolicy`. Everything is added through `registries`:
 *
 *   routes           approve, request-changes, run/resume, kit/retry, setup, config (actions.ts)
 *   guard rule       action paths, the credentials file, agent writes to aidlc/aidlc.config.toml (guards.ts)
 *   command verbs    /aidlc resume, /aidlc pause
 *   refresh hooks    turn end (heal cause, reminder), agent created (restart path), body changed
 *   Now provider     setup, questions, approvals, paused, approved or changed outside the pane, held, done
 *   state reminder   the `aidlc:resume` part (phase, next ready task, failing gate)
 *
 * plus six plain listeners on that child (released with it): `session/event`,
 * `goal/activation-changed`, `agent/error`, `agent/turn-stopping`, `agent/status`, `agent/disposed`. No model tool is registered:
 * nothing a model can call reaches `resume`, an approval or the settings.
 *
 * The core starts this entry only in the child context that has all four wave 8 services
 * (`ctx.inject(WAVE8_INJECT, ...)`, src/host/index.ts). Called with any other context (a suite, a
 * caller outside the core) that has none of them and passes no ports, it registers nothing.
 */

import { summarizeWorkspace } from '../../detect/scan.js'
import type { BorderlineRequest } from '../../detect/index.js'
import { WAVE8_INJECT } from '../internal.js'
import type { AgentLike, Any } from '../internal.js'
import type { Registries } from '../registries.js'
import { askBorderline } from './detect.js'
import type { LoopRuntimeValues, StartOptions } from './wire.js'
import { contextPorts, startLoop } from './wire.js'

export { askBorderline, personSwitchedOff } from './detect.js'
export { LoopHost, personTurnedOff, setupApprovalId, startAfterCampaignStop } from './loop.js'
export { RUN_OBJECTIVE, GATE_BLOCK } from './goal.js'
export { loopGuardRule } from './guards.js'
export { startLoop } from './wire.js'

function hasWave8(ctx: Any): boolean {
  return WAVE8_INJECT.some(name => {
    try { return ctx?.[name] !== undefined && ctx?.[name] !== null } catch { return false }
  })
}

/** The real Cortex runtime values, loaded when the loop starts (so a suite can import this file without them). */
async function cortexValues(): Promise<LoopRuntimeValues> {
  const llm = await import('@cortex/llm')
  return {
    createUserMessage: message => llm.createUserMessage(message as Any),
    assembler: () => new llm.BlockAssembler() as Any,
  }
}

/**
 * The borderline call on the session's own model, for the campaign host (requests/A13.md item 3):
 * `ctx` is the wave 8 child context (its `llm` service), the request comes from
 * `buildBorderlinePrompt`. Resolves to the raw answer, or null when the call failed or timed out.
 */
export async function askBorderlineWith(ctx: unknown, agent: AgentLike, request: BorderlineRequest, signal?: AbortSignal): Promise<string | null> {
  return askBorderline(contextPorts(ctx as Any, await cortexValues()).ask, agent, request, signal)
}

/** The entry (E.5): returns a promise the core awaits; registers nothing outside the wave 8 child. */
export function apply(ctx: unknown, registries: Registries, options: StartOptions = {}): Promise<void> {
  return applyLoop(ctx, registries, options)
}

async function applyLoop(ctx: unknown, registries: Registries, options: StartOptions): Promise<void> {
  const child = ctx as Any
  if (!hasWave8(child) && options.ports === undefined) return
  const runtime = options.runtime ?? (options.ports === undefined ? await cortexValues() : undefined)
  const run = (): (() => void) => startLoop(child, registries, {
    summarize: root => summarizeWorkspace(root, { writableRoots: registries.host.writableRoots?.(root) ?? [] }), ...options, ...runtime === undefined ? {} : { runtime },
  }).dispose
  if (typeof child?.effect === 'function') child.effect(run, 'aidlc loop')
  else run()
}
