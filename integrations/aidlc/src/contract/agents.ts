/** The live agent tree (MASTER-PLAN A.3 "Live agent tree", FINAL-DESIGN 12.3). */

import type { AgentTag } from './snapshot.js'

export interface AgentActivity {                         // projection 'agentActivity', every session
  v: 1; status: 'idle' | 'running' | 'completed' | 'failed' | 'interrupted'
  current: { tool: string | null; text: string; since: number } | null
  steps: number; toolCalls: number; startedAt: number | null; endedAt: number | null; lastError: string | null
  recent: { text: string; at: number }[]                 // last 12, for the Agent layer
}
export const ACTIVITY_STATUSES: readonly AgentActivity['status'][] = ['idle', 'running', 'completed', 'failed', 'interrupted']

export interface AgentNode {                             // client-assembled
  id: string; parentId: string | null; depth: number; label: string
  status: 'provisioning' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'interrupted'
  activity: AgentActivity['current']; recent: AgentActivity['recent']
  steps: number; toolCalls: number; tokens: number; model: string | null
  startedAt: number; endedAt: number | null; lastError: string | null
  tag: AgentTag | null; children: AgentNode[]
}
export const NODE_STATUSES: readonly AgentNode['status'][] = ['provisioning', 'running', 'waiting', 'idle', 'completed', 'failed', 'interrupted']
