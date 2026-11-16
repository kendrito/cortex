/** Test helper: a live agent tree for a snapshot (the client assembles this from projections in the app). */
import type { AgentNode, AidlcSnapshot } from '../../src/contract/index.js'

export const T0 = Date.parse('2026-11-13T14:00:00.000Z')

export function node(id: string, over: Partial<AgentNode> = {}): AgentNode {
  return {
    id, parentId: 'session-1', depth: 1, label: id, status: 'running', activity: { tool: 'shell', text: `Working on ${id}`, since: T0 },
    recent: [{ text: `Working on ${id}`, at: T0 }], steps: 3, toolCalls: 2, tokens: 1200, model: 'DeepSeek V4.1 Flash',
    startedAt: T0, endedAt: null, lastError: null, tag: null, children: [], ...over,
  }
}

/** Root plus one child per tagged agent, with optional per-agent overrides. */
export function treeFor(snap: AidlcSnapshot, over: Record<string, Partial<AgentNode>> = {}, rootOver: Partial<AgentNode> = {}): AgentNode {
  const children = snap.team.live.map((tag, i) => node(tag.agentId, { tag, startedAt: T0 + i * 1000, ...over[tag.agentId] }))
  return { ...node('session-1', { parentId: null, depth: 0, label: 'Orchestrator', activity: { tool: null, text: `${String(children.length)} agents working`, since: T0 } }), children, ...rootOver }
}
