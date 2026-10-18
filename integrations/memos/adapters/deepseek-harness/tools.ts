/**
 * The memory tools Cortex exposes: `memos_search` to broaden an automatic
 * recall and `memos_remember` to save one lasting fact on request. Recall is
 * already injected each turn, so no expansion, timeline, world-model or
 * learned-skill tools are registered.
 */

import type { Context } from "@cortex/cordis";
import { defineTool } from "@cortex/tools";
import type { JsonValue } from "@cortex/util-values";

import type {
  RetrievalQueryDTO,
  RetrievalResultDTO,
  RuntimeNamespace,
  SessionId,
} from "../../agent-contract/dto.js";
import type { MemoryCore } from "../../agent-contract/memory-core.js";
import { MEMORY_KINDS, type MemoryKind } from "../../core/curation/salience.js";

import {
  DEEPSEEK_HARNESS_AGENT,
  cortexMemoryNamespace,
  extractDeepSeekHarnessLlmRoute,
  type DshAgentLike,
  type DshSessionLike,
} from "./bridge.js";
import type { DeepSeekHarnessLlmRoute } from "./host-llm.js";
import {
  isDeepSeekHarnessTimeout,
  waitForDeepSeekHarnessDeadline,
} from "./deadline.js";

export interface DeepSeekHarnessToolsOptions {
  core: MemoryCore;
  profileId: string;
  maxBodyChars: number;
  /** Shared foreground retrieval budget used by memos_search. */
  searchTimeoutMs?: number;
  now?: () => number;
  runWithLlmRoute: <T>(
    route: DeepSeekHarnessLlmRoute,
    operation: () => Promise<T>,
  ) => Promise<T>;
}

const JSON_OUTPUT = {
  schema: {
    type: "object" as const,
    additionalProperties: true,
    properties: {
      text: { type: "string" as const, required: true },
    },
  },
  render: (_args: unknown, value: Record<string, unknown>) => [{
    type: "text" as const,
    text: typeof value["text"] === "string"
      ? value["text"]
      : JSON.stringify(value),
  }],
} as const;

export function registerDeepSeekHarnessTools(
  ctx: Context,
  options: DeepSeekHarnessToolsOptions,
): () => void {
  const bodyCap = options.maxBodyChars;
  const searchTimeoutMs = options.searchTimeoutMs ?? 3_000;
  const now = options.now ?? (() => Date.now());
  const disposers: Array<() => void> = [];

  try {

  disposers.push(ctx.tools.register(defineTool({
    name: "memos_search",
    description:
      "Search long-term MemOS memory across prior traces, learned policies, world models, and skills. " +
      "Use this before claiming that earlier user context is unavailable.",
    parameters: {
      query: {
        type: "string",
        required: true,
        description: "A concise free-text memory query.",
      },
      maxResults: {
        type: "integer",
        description: "Maximum results per tier (1-50).",
      },
      tier1topK: { type: "integer", description: "Skill result limit (0-100)." },
      tier2topK: { type: "integer", description: "Trace/policy result limit (0-100)." },
      tier3topK: { type: "integer", description: "World-model result limit (0-100)." },
      sessionScope: {
        type: "boolean",
        description: "Restrict results to the current DSH session.",
      },
    },
    output: JSON_OUTPUT,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const query = requireText(args.query, "query");
      const agent = exec.agent;
      const namespace = namespaceFor(agent?.session, options.profileId);
      const sessionId = args.sessionScope === true ? agent?.id : undefined;
      const deadlineAt = now() + searchTimeoutMs;
      const searchQuery: RetrievalQueryDTO = {
          agent: DEEPSEEK_HARNESS_AGENT,
          namespace,
          sessionId: sessionId as SessionId | undefined,
          query,
          reason: "tool_driven",
          deadlineAt,
          llmFilterMalformedRetries: 0,
          topK: topKFromArgs(args),
      };
      let timedOut = false;
      let result: RetrievalResultDTO;
      try {
        const operation = runWithToolLlmRoute(options, agent, () => observeAbort(
          exec.signal,
          () => options.core.searchMemory(searchQuery, {
            signal: exec.signal,
            foreground: true,
          }),
        ));
        result = await waitForDeepSeekHarnessDeadline(operation, {
          deadlineAt,
          signal: exec.signal,
          now,
          timeoutMessage: `MemOS search exceeded ${searchTimeoutMs}ms`,
        });
      } catch (error) {
        if (!isDeepSeekHarnessTimeout(error)) throw error;
        timedOut = true;
        result = {
          query: searchQuery,
          hits: [],
          injectedContext: "",
          tierLatencyMs: { tier1: 0, tier2: 0, tier3: 0 },
        };
      }
      const hits = result.hits.map((hit) => ({
        tier: hit.tier,
        refKind: hit.refKind,
        refId: hit.refId,
        score: hit.score,
        snippet: clip(hit.snippet, bodyCap),
      }));
      return {
        text: formatHits(hits),
        hits,
        tierLatencyMs: result.tierLatencyMs,
        ...(timedOut ? { timedOut: true } : {}),
      };
    },
  })));

  disposers.push(ctx.tools.register(defineTool({
    name: "memos_remember",
    description:
      "Save one lasting fact to long-term memory: a preference, standing instruction, decision with its reason, " +
      "or stable fact about the user's projects, environment or people. Only when the user asks you to remember " +
      "something or states something that should hold in future sessions. Never task progress, code, logs or secrets. " +
      "A similar existing memory is updated instead of duplicated.",
    parameters: {
      text: {
        type: "string",
        required: true,
        description: "One short standalone statement, e.g. \"User prefers pnpm over npm in all repos.\"",
      },
      kind: {
        type: "string",
        enum: [...MEMORY_KINDS],
        description: "What kind of memory this is.",
      },
      importance: {
        type: "integer",
        description: "1-5; 5 = core standing rule. Default 4.",
      },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      const text = requireText(args.text, "text");
      if (!options.core.rememberMemory) throw new Error("this memory build cannot store explicit memories");
      const agent = exec.agent;
      const kind = typeof args.kind === "string" && (MEMORY_KINDS as readonly string[]).includes(args.kind)
        ? args.kind as MemoryKind
        : undefined;
      const importance = typeof args.importance === "number" ? args.importance : undefined;
      const written = await runWithToolLlmRoute(options, agent, () => observeAbort(
        exec.signal,
        () => options.core.rememberMemory!({
          agent: DEEPSEEK_HARNESS_AGENT,
          namespace: namespaceFor(agent?.session, options.profileId),
          text,
          ...(kind ? { kind } : {}),
          ...(importance !== undefined ? { importance } : {}),
        }),
      ));
      if (!written) {
        return jsonResult({
          text: "Not saved: the statement was empty, too short, or looked like it contained a credential.",
          saved: false,
        });
      }
      return jsonResult({
        text: written.action === "update"
          ? `Updated memory ${written.id}: ${written.text}`
          : `Saved memory ${written.id}: ${written.text}`,
        saved: true,
        id: written.id,
        action: written.action,
        kind: written.kind,
        importance: written.importance,
        ...(written.replaced ? { replaced: written.replaced } : {}),
      });
    },
  })));
  } catch (error) {
    disposeAll(disposers);
    throw error;
  }

  return () => disposeAll(disposers);
}

function disposeAll(disposers: Array<() => void>): void {
  for (const dispose of disposers.splice(0).reverse()) dispose();
}

async function observeAbort<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const result = await operation();
  signal.throwIfAborted();
  return result;
}

function runWithToolLlmRoute<T>(
  options: DeepSeekHarnessToolsOptions,
  agent: DshAgentLike | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  const route = agent === undefined
    ? undefined
    : extractDeepSeekHarnessLlmRoute(agent);
  return route === undefined
    ? operation()
    : options.runWithLlmRoute(route, operation);
}

function namespaceFor(
  session: DshSessionLike | undefined,
  profileId: string,
): RuntimeNamespace {
  return cortexMemoryNamespace(session, profileId);
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function boundedInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  return typeof value === "number" && Number.isInteger(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

function topKFromArgs(args: {
  maxResults?: number;
  tier1topK?: number;
  tier2topK?: number;
  tier3topK?: number;
}): { tier1: number; tier2: number; tier3: number } | undefined {
  const shared = args.maxResults === undefined
    ? undefined
    : boundedInteger(args.maxResults, 10, 1, 50);
  const tier1 = args.tier1topK === undefined
    ? shared
    : boundedInteger(args.tier1topK, 0, 0, 100);
  const tier2 = args.tier2topK === undefined
    ? shared
    : boundedInteger(args.tier2topK, 0, 0, 100);
  const tier3 = args.tier3topK === undefined
    ? shared
    : boundedInteger(args.tier3topK, 0, 0, 100);
  return tier1 === undefined && tier2 === undefined && tier3 === undefined
    ? undefined
    : {
      tier1: tier1 ?? 0,
      tier2: tier2 ?? 0,
      tier3: tier3 ?? 0,
    };
}

function clip(value: string | undefined | null, maxChars: number): string {
  if (!value) return "";
  return value.length <= maxChars
    ? value
    : `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

function formatHits(
  hits: Array<{ refKind: string; refId: string; score: number; snippet: string }>,
): string {
  if (hits.length === 0) return "No relevant memories found.";
  return `Found ${hits.length} memories:\n\n${hits.map((hit, i) =>
    `${i + 1}. [${hit.refKind}:${hit.refId}] ${hit.snippet} (score=${hit.score.toFixed(3)})`,
  ).join("\n")}`;
}


function jsonResult(
  value: Record<string, unknown> & { text: string },
): { text: string } & Record<string, JsonValue> {
  // The tool runtime requires canonical lossless JSON. Round-tripping here
  // removes TypeScript-only `undefined` fields introduced by union inference
  // and detaches DTO objects before they cross into DSH.
  return JSON.parse(JSON.stringify(value)) as { text: string } & Record<string, JsonValue>;
}
