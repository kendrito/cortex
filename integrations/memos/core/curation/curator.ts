/**
 * Memory curator — the selective write path for long-term memory.
 *
 * `curate()` runs the salience gate over a batch of finished turns and writes
 * only durable items as compact memory rows (traces tagged `memory`). Updates
 * replace an existing memory instead of duplicating it. `remember()` is the
 * explicit path used by the `memos_remember` tool. `tidy()` scores what is
 * already stored with the same rubric and archives low-value rows into
 * `memory_archive`; `restore()` puts an archive batch back unchanged.
 */

import { ids } from "../id.js";
import type { Embedder } from "../embedding/index.js";
import type { LlmClient } from "../llm/index.js";
import type { Logger } from "../logger/types.js";
import { maskSecretText } from "../logger/redact.js";
import { extractTags } from "../retrieval/query-builder.js";
import { ownerFromNamespace } from "../runtime/namespace.js";
import type { Repos } from "../storage/repos/index.js";
import { fromBlob, toBlob } from "../storage/repos/_helpers.js";
import type { StorageDb } from "../storage/types.js";
import type {
  EpisodeId,
  EmbeddingVector,
  PolicyId,
  SessionId,
  SkillId,
  TraceId,
  TraceRow,
  WorldModelId,
} from "../types.js";
import type { RuntimeNamespace } from "../../agent-contract/dto.js";
import {
  applyGate,
  buildSalienceUserMessage,
  clipMemoryText,
  heuristicSalience,
  isTrivialTurn,
  parseSalienceItems,
  SALIENCE_OP,
  SALIENCE_SYSTEM_PROMPT,
  TIDY_OP,
  TIDY_SYSTEM_PROMPT,
  validateSalienceShape,
  type ExchangeTurn,
  type MemoryKind,
  type RelatedMemory,
  type SalienceItem,
} from "./salience.js";

export const MEMORY_TAG = "memory";
const MEMORY_KIND_TAG_PREFIX = "memory:";
/**
 * Cosine (local MiniLM) at or above which a new memory is treated as the same
 * fact and updates the existing row. Paraphrases of one rule land ~0.85-0.97;
 * distinct facts about the same topic stay well below.
 */
const DUPLICATE_SIMILARITY = 0.85;
/** Minimum cosine for an existing memory to be shown to the gate as related. */
const RELATED_SIMILARITY = 0.25;
const RELATED_LIMIT = 8;
/** Most recent memories always shown to the gate, so it can see near-duplicates. */
const RECENT_LIMIT = 6;
const TIDY_BATCH = 20;

export interface CurateInput {
  namespace: RuntimeNamespace;
  agent: string;
  exchange: ExchangeTurn[];
  minImportance: number;
  signal?: AbortSignal;
}

export interface CuratedWrite {
  id: string;
  action: "insert" | "update";
  text: string;
  kind: MemoryKind;
  importance: number;
  replaced?: string;
}

export interface CurateResult {
  /** `llm` when the model answered, `heuristic` when it was unavailable or failed, `skipped` for trivial batches. */
  decision: "llm" | "heuristic" | "skipped";
  kept: SalienceItem[];
  dropped: Array<SalienceItem & { reason: string }>;
  written: CuratedWrite[];
  error?: string;
}

export interface RememberInput {
  namespace: RuntimeNamespace;
  agent: string;
  text: string;
  kind?: MemoryKind;
  importance?: number;
}

export interface TidyInput {
  minImportance: number;
  dryRun: boolean;
  signal?: AbortSignal;
  /** Cap on model calls for one pass (each scores up to 20 entries). */
  maxCalls?: number;
}

export interface TidyEntryScore {
  refKind: "trace" | "policy" | "skill" | "world_model";
  refId: string;
  text: string;
  importance: number;
  keep: boolean;
  reason: string;
}

export interface TidyResult {
  batchId: string | null;
  dryRun: boolean;
  scored: number;
  archived: TidyEntryScore[];
  kept: TidyEntryScore[];
  unscored: number;
  before: Record<"trace" | "policy" | "skill" | "world_model", number>;
  after: Record<"trace" | "policy" | "skill" | "world_model", number>;
}

export interface MemoryCuratorDeps {
  db: StorageDb;
  repos: Repos;
  embedder: Embedder | null;
  llm: LlmClient | null;
  log: Logger;
  now?: () => number;
}

export interface MemoryCurator {
  curate(input: CurateInput): Promise<CurateResult>;
  remember(input: RememberInput): Promise<CuratedWrite | null>;
  tidy(input: TidyInput): Promise<TidyResult>;
  restore(batchId: string): Promise<{ restored: number }>;
}

export function isMemoryTrace(row: { tags?: readonly string[] | null }): boolean {
  return row.tags?.includes(MEMORY_TAG) === true;
}

export function memoryKindFromTags(tags: readonly string[] | null | undefined): string | undefined {
  const tag = tags?.find((t) => t.startsWith(MEMORY_KIND_TAG_PREFIX));
  return tag ? tag.slice(MEMORY_KIND_TAG_PREFIX.length) : undefined;
}

export function createMemoryCurator(deps: MemoryCuratorDeps): MemoryCurator {
  const now = deps.now ?? Date.now;
  const log = deps.log;

  function ownerWhere(ns: RuntimeNamespace): { where: string; params: Record<string, unknown> } {
    const owner = ownerFromNamespace(ns);
    return {
      where: "owner_agent_kind = @mem_kind AND owner_profile_id = @mem_profile AND owner_workspace_id IS @mem_ws",
      params: {
        mem_kind: owner.ownerAgentKind,
        mem_profile: owner.ownerProfileId,
        mem_ws: owner.ownerWorkspaceId,
      },
    };
  }

  async function embed(text: string): Promise<EmbeddingVector | null> {
    if (!deps.embedder) return null;
    try {
      return await deps.embedder.embedOne({ text, role: "document" });
    } catch (err) {
      log.warn("memory.embed_failed", { err: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  async function embedQuery(text: string): Promise<EmbeddingVector | null> {
    if (!deps.embedder) return null;
    try {
      return await deps.embedder.embedOne({ text, role: "query" });
    } catch {
      return null;
    }
  }

  function memoryHits(ns: RuntimeNamespace, vec: EmbeddingVector, k: number): Array<{ id: string; score: number }> {
    const { where, params } = ownerWhere(ns);
    return deps.repos.traces
      .searchByVector(vec, k, { where, params, anyOfTags: [MEMORY_TAG] })
      .map((hit) => ({ id: hit.id, score: hit.score }));
  }

  function recentMemories(ns: RuntimeNamespace, limit: number): TraceRow[] {
    const { where, params } = ownerWhere(ns);
    const rows = deps.db.prepare<Record<string, unknown>, { id: string }>(
      `SELECT id FROM traces WHERE ${where} AND instr(tags_json, '"${MEMORY_TAG}"') > 0 ORDER BY ts DESC LIMIT ${Math.max(1, limit)}`,
    ).all(params);
    return deps.repos.traces.getManyByIds(rows.map((r) => r.id as TraceId));
  }

  async function relatedMemories(ns: RuntimeNamespace, exchange: readonly ExchangeTurn[]): Promise<RelatedMemory[]> {
    // The assistant often restates facts, so it is part of the query too.
    const query = exchange
      .map((t) => `${t.userText}\n${t.agentText.slice(0, 600)}`)
      .join("\n")
      .slice(0, 2_000);
    const vec = query ? await embedQuery(query) : null;
    const ids = new Set<string>();
    if (vec) {
      for (const hit of memoryHits(ns, vec, RELATED_LIMIT)) {
        if (hit.score >= RELATED_SIMILARITY) ids.add(hit.id);
      }
    }
    for (const row of recentMemories(ns, RECENT_LIMIT)) ids.add(row.id);
    const rows = deps.repos.traces.getManyByIds([...ids] as TraceId[]);
    return rows.map((row) => ({
      id: row.id,
      text: row.summary || row.userText,
      kind: memoryKindFromTags(row.tags),
    }));
  }

  /** One long-lived session + closed episode per owner holds its memory rows. */
  function ensureMemoryBook(ns: RuntimeNamespace, agent: string, ts: number): { sessionId: SessionId; episodeId: EpisodeId } {
    const owner = ownerFromNamespace(ns);
    const key = stableKey(`${owner.ownerAgentKind}|${owner.ownerProfileId}|${owner.ownerWorkspaceId ?? ""}`);
    const sessionId = `mem_${key}` as SessionId;
    const episodeId = `ep_mem_${key}` as EpisodeId;
    if (!deps.repos.sessions.getById(sessionId)) {
      deps.repos.sessions.upsert({
        id: sessionId,
        agent: agent as never,
        ownerAgentKind: owner.ownerAgentKind as never,
        ownerProfileId: owner.ownerProfileId,
        ownerWorkspaceId: owner.ownerWorkspaceId,
        startedAt: ts,
        lastSeenAt: ts,
        meta: { curatedMemory: true, title: "Long-term memory" },
      });
    } else {
      deps.repos.sessions.touch(sessionId, ts);
    }
    if (!deps.repos.episodes.getById(episodeId)) {
      deps.repos.episodes.insert({
        id: episodeId,
        sessionId,
        ownerAgentKind: owner.ownerAgentKind,
        ownerProfileId: owner.ownerProfileId,
        ownerWorkspaceId: owner.ownerWorkspaceId,
        startedAt: ts,
        endedAt: ts,
        traceIds: [],
        rTask: null,
        status: "closed",
        // `lightweightMemory` keeps every reward / reflection / recovery scan
        // away from these rows; they are facts, not task trajectories.
        meta: { lightweightMemory: true, curatedMemory: true, title: "Long-term memory" },
      });
    }
    return { sessionId, episodeId };
  }

  async function write(
    ns: RuntimeNamespace,
    agent: string,
    item: SalienceItem,
  ): Promise<CuratedWrite> {
    const ts = now();
    const text = clipMemoryText(item.text);
    const vec = await embed(text);
    let target: TraceRow | null = null;
    if (item.supersedes) {
      const row = deps.repos.traces.getById(item.supersedes as TraceId);
      if (row && isMemoryTrace(row) && sameOwner(row, ns)) target = row;
    }
    if (!target && vec) {
      const best = memoryHits(ns, vec, 1)[0];
      if (best && best.score >= DUPLICATE_SIMILARITY) {
        target = deps.repos.traces.getById(best.id as TraceId);
      }
    }
    const importance = target
      ? Math.max(item.importance, Math.round((target.priority ?? 0) * 5))
      : item.importance;
    const tags = memoryTags(item.kind, text);
    if (target) {
      const previous = target.summary || target.userText;
      const replaced = previous !== text ? previous : undefined;
      deps.repos.traces.upsert({
        ...target,
        ts,
        userText: text,
        summary: text,
        tags,
        value: importance / 5,
        priority: importance / 5,
        reflection: replaced ? `Previously: ${replaced}` : target.reflection,
        vecSummary: vec ?? target.vecSummary,
      });
      return { id: target.id, action: "update", text, kind: item.kind, importance, ...(replaced ? { replaced } : {}) };
    }
    const book = ensureMemoryBook(ns, agent, ts);
    const owner = ownerFromNamespace(ns);
    const id = ids.trace() as TraceId;
    deps.repos.traces.insert({
      id,
      episodeId: book.episodeId,
      sessionId: book.sessionId,
      ownerAgentKind: owner.ownerAgentKind,
      ownerProfileId: owner.ownerProfileId,
      ownerWorkspaceId: owner.ownerWorkspaceId,
      ts,
      userText: text,
      agentText: "",
      summary: text,
      toolCalls: [],
      agentThinking: null,
      reflection: null,
      value: importance / 5,
      alpha: 0,
      rHuman: null,
      priority: importance / 5,
      tags,
      errorSignatures: [],
      vecSummary: vec,
      vecAction: null,
      turnId: ts,
      schemaVersion: 1,
    } as TraceRow);
    deps.repos.episodes.appendTrace(book.episodeId, [id]);
    return { id, action: "insert", text, kind: item.kind, importance };
  }

  async function curate(input: CurateInput): Promise<CurateResult> {
    const exchange = input.exchange.filter((t) => !isTrivialTurn(t));
    if (exchange.length === 0) {
      return { decision: "skipped", kept: [], dropped: [], written: [] };
    }
    const related = await relatedMemories(input.namespace, exchange);
    let items: SalienceItem[];
    let decision: CurateResult["decision"] = "llm";
    let error: string | undefined;
    if (deps.llm) {
      try {
        const rsp = await deps.llm.completeJson<unknown>(
          [
            { role: "system", content: SALIENCE_SYSTEM_PROMPT },
            { role: "user", content: buildSalienceUserMessage({ exchange, related }) },
          ],
          {
            op: SALIENCE_OP,
            phase: "capture",
            temperature: 0,
            maxTokens: 600,
            signal: input.signal,
            schemaHint: '{"memories": [{"text": str, "kind": str, "importance": 1-5, "stable": bool, "supersedes": str|null}]}',
            validate: validateSalienceShape as (v: unknown) => asserts v is unknown,
            malformedRetries: 1,
          },
        );
        items = parseSalienceItems(rsp.value, new Set(related.map((m) => m.id)));
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
        decision = "heuristic";
        items = heuristicSalience(exchange);
        log.warn("memory.salience_fallback", { err: error });
      }
    } else {
      decision = "heuristic";
      items = heuristicSalience(exchange);
    }
    const gate = applyGate(items, input.minImportance);
    const written: CuratedWrite[] = [];
    for (const item of gate.kept) {
      try {
        written.push(await write(input.namespace, input.agent, item));
      } catch (err) {
        log.warn("memory.write_failed", { err: err instanceof Error ? err.message : String(err) });
      }
    }
    log.info("memory.curated", {
      decision,
      turns: exchange.length,
      proposed: items.length,
      kept: gate.kept.length,
      written: written.length,
    });
    return { decision, kept: gate.kept, dropped: gate.dropped, written, ...(error ? { error } : {}) };
  }

  async function remember(input: RememberInput): Promise<CuratedWrite | null> {
    const masked = maskSecretText(input.text ?? "");
    const text = clipMemoryText(masked.text);
    if (masked.changed || text.length < 8) return null;
    const item: SalienceItem = {
      text,
      kind: input.kind ?? "fact",
      importance: Math.max(1, Math.min(5, Math.round(input.importance ?? 4))),
      stable: true,
    };
    return write(input.namespace, input.agent, item);
  }

  // ─── Tidy / restore ───────────────────────────────────────────────────────

  function counts(): TidyResult["before"] {
    const one = (sql: string): number => Number((deps.db.prepare<unknown, { n: number }>(sql).get() as { n: number } | undefined)?.n ?? 0);
    return {
      trace: one("SELECT count(*) AS n FROM traces"),
      policy: one("SELECT count(*) AS n FROM policies WHERE status != 'archived'"),
      skill: one("SELECT count(*) AS n FROM skills WHERE status != 'archived'"),
      world_model: one("SELECT count(*) AS n FROM world_model WHERE status != 'archived'"),
    };
  }

  interface TidyEntry {
    refKind: TidyEntryScore["refKind"];
    refId: string;
    text: string;
  }

  function tidyEntries(): TidyEntry[] {
    const out: TidyEntry[] = [];
    for (const row of deps.repos.traces.list({ limit: 5_000 })) {
      const parts = [
        row.summary ? `summary: ${row.summary}` : "",
        row.userText ? `user: ${row.userText}` : "",
        row.agentText ? `assistant: ${row.agentText}` : "",
        row.toolCalls?.length ? `tools: ${[...new Set(row.toolCalls.map((t) => t.name))].join(", ")}` : "",
      ].filter(Boolean);
      out.push({ refKind: "trace", refId: row.id, text: clipTidy(parts.join("\n")) });
    }
    for (const row of deps.repos.policies.list({ limit: 2_000 })) {
      if (row.status === "archived") continue;
      out.push({ refKind: "policy", refId: row.id, text: clipTidy(`experience: ${row.title}\nwhen: ${row.trigger}\ndo: ${row.procedure}`) });
    }
    for (const row of deps.repos.skills.list({ limit: 2_000 })) {
      if (row.status === "archived") continue;
      out.push({ refKind: "skill", refId: row.id, text: clipTidy(`skill: ${row.name}\n${row.invocationGuide}`) });
    }
    for (const row of deps.repos.worldModel.list({ limit: 2_000 })) {
      if ((row as { status?: string }).status === "archived") continue;
      out.push({ refKind: "world_model", refId: row.id, text: clipTidy(`environment: ${row.title}\n${row.body}`) });
    }
    return out;
  }

  async function scoreBatch(batch: TidyEntry[], signal?: AbortSignal): Promise<Map<number, { importance: number; keep: boolean; reason: string }>> {
    const payload = batch.map((e, idx) => ({ idx, kind: e.refKind, text: maskSecretText(e.text).text }));
    const rsp = await deps.llm!.completeJson<{ scores: unknown[] }>(
      [
        { role: "system", content: TIDY_SYSTEM_PROMPT },
        { role: "user", content: JSON.stringify({ entries: payload }) },
      ],
      {
        op: TIDY_OP,
        phase: "tidy",
        temperature: 0,
        maxTokens: 1_500,
        signal,
        schemaHint: '{"scores": [{"idx": int, "importance": 1-5, "keep": bool, "reason": str}]}',
        validate: ((v: unknown) => {
          if (!v || typeof v !== "object" || !Array.isArray((v as { scores?: unknown }).scores)) {
            throw new Error("expected {\"scores\": [...]}");
          }
        }) as (v: unknown) => asserts v is { scores: unknown[] },
        malformedRetries: 1,
      },
    );
    const out = new Map<number, { importance: number; keep: boolean; reason: string }>();
    for (const raw of rsp.value.scores) {
      const r = raw as Record<string, unknown>;
      const idx = Number(r.idx);
      if (!Number.isInteger(idx) || idx < 0 || idx >= batch.length) continue;
      const importance = Math.max(1, Math.min(5, Math.round(Number(r.importance) || 1)));
      out.set(idx, { importance, keep: r.keep !== false, reason: typeof r.reason === "string" ? r.reason.slice(0, 200) : "" });
    }
    return out;
  }

  function archiveEntry(batchId: string, score: TidyEntryScore, ts: number): boolean {
    const insert = deps.db.prepare<Record<string, unknown>>(
      `INSERT INTO memory_archive (id, batch_id, ref_kind, ref_id, prior_json, importance, reason, archived_at)
       VALUES (@id, @batch_id, @ref_kind, @ref_id, @prior_json, @importance, @reason, @archived_at)`,
    );
    const base = {
      id: `ar_${ids.span()}`,
      batch_id: batchId,
      ref_kind: score.refKind,
      ref_id: score.refId,
      importance: score.importance,
      reason: score.reason,
      archived_at: ts,
    };
    switch (score.refKind) {
      case "trace": {
        const row = deps.repos.traces.getById(score.refId as TraceId);
        if (!row) return false;
        const links = deps.db.prepare<{ id: string }, Record<string, unknown>>(
          "SELECT trace_id, policy_id, episode_id, created_at FROM trace_policy_links WHERE trace_id=@id",
        ).all({ id: row.id });
        // feedback / skill_trials reference traces ON DELETE SET NULL; keep their ids so restore can re-link them.
        const refIds = (table: "feedback" | "skill_trials"): string[] => deps.db.prepare<{ id: string }, { id: string }>(
          `SELECT id FROM ${table} WHERE trace_id=@id`,
        ).all({ id: row.id }).map((r) => r.id);
        insert.run({
          ...base,
          prior_json: JSON.stringify({ row: serializeTrace(row), links, feedback: refIds("feedback"), skillTrials: refIds("skill_trials") }),
        });
        deps.repos.traces.deleteById(row.id);
        return true;
      }
      case "policy": {
        const row = deps.repos.policies.getById(score.refId as PolicyId);
        if (!row || row.status === "archived") return false;
        insert.run({ ...base, prior_json: JSON.stringify({ status: row.status }) });
        deps.repos.policies.upsert({ ...row, status: "archived", updatedAt: ts } as typeof row);
        return true;
      }
      case "skill": {
        const row = deps.repos.skills.getById(score.refId as SkillId);
        if (!row || row.status === "archived") return false;
        insert.run({ ...base, prior_json: JSON.stringify({ status: row.status }) });
        deps.repos.skills.setStatus(row.id, "archived", ts);
        return true;
      }
      case "world_model": {
        const row = deps.repos.worldModel.getById(score.refId as WorldModelId);
        const status = (row as { status?: string } | null)?.status;
        if (!row || status === "archived") return false;
        insert.run({ ...base, prior_json: JSON.stringify({ status: status ?? "active" }) });
        deps.repos.worldModel.setStatus(row.id, "archived", ts);
        return true;
      }
    }
  }

  async function tidy(input: TidyInput): Promise<TidyResult> {
    if (!deps.llm) throw new Error("tidy needs the selected Cortex model; nothing was archived");
    const before = counts();
    const entries = tidyEntries();
    const maxCalls = Math.max(1, input.maxCalls ?? 25);
    const scores: TidyEntryScore[] = [];
    let unscored = 0;
    for (let i = 0; i < entries.length; i += TIDY_BATCH) {
      const batch = entries.slice(i, i + TIDY_BATCH);
      if (i / TIDY_BATCH >= maxCalls) {
        unscored += batch.length;
        continue;
      }
      let result: Map<number, { importance: number; keep: boolean; reason: string }>;
      try {
        result = await scoreBatch(batch, input.signal);
      } catch (err) {
        // A failed batch is left untouched: never archive what was not scored.
        log.warn("memory.tidy_batch_failed", { err: err instanceof Error ? err.message : String(err) });
        unscored += batch.length;
        continue;
      }
      batch.forEach((entry, idx) => {
        const s = result.get(idx);
        if (!s) {
          unscored++;
          return;
        }
        scores.push({ ...entry, ...s });
      });
    }
    const lowValue = (s: TidyEntryScore): boolean => s.importance < input.minImportance && !(s.keep && s.importance >= 2);
    const archived = scores.filter(lowValue);
    const kept = scores.filter((s) => !lowValue(s));
    let batchId: string | null = null;
    if (!input.dryRun && archived.length > 0) {
      batchId = `tidy_${now()}`;
      const ts = now();
      deps.db.tx(() => {
        for (const s of archived) archiveEntry(batchId!, s, ts);
      });
    }
    return {
      batchId,
      dryRun: input.dryRun,
      scored: scores.length,
      archived,
      kept,
      unscored,
      before,
      after: input.dryRun ? before : counts(),
    };
  }

  async function restore(batchId: string): Promise<{ restored: number }> {
    const rows = deps.db.prepare<{ batch: string }, { id: string; ref_kind: string; ref_id: string; prior_json: string }>(
      "SELECT id, ref_kind, ref_id, prior_json FROM memory_archive WHERE batch_id=@batch AND restored_at IS NULL",
    ).all({ batch: batchId });
    const ts = now();
    let restored = 0;
    const markRestored = deps.db.prepare<{ id: string; ts: number }>(
      "UPDATE memory_archive SET restored_at=@ts WHERE id=@id",
    );
    deps.db.tx(() => {
      for (const row of rows) {
        const prior = JSON.parse(row.prior_json) as Record<string, unknown>;
        if (row.ref_kind === "trace") {
          const trace = deserializeTrace(prior.row as Record<string, unknown>);
          if (!deps.repos.traces.getById(trace.id)) deps.repos.traces.insert(trace);
          const linkInsert = deps.db.prepare<Record<string, unknown>>(
            "INSERT OR IGNORE INTO trace_policy_links (trace_id, policy_id, episode_id, created_at) VALUES (@trace_id, @policy_id, @episode_id, @created_at)",
          );
          for (const link of (prior.links as Array<Record<string, unknown>> | undefined) ?? []) {
            try {
              linkInsert.run(link);
            } catch {
              /* the linked policy may have been deleted since */
            }
          }
          for (const [table, refIds] of [["feedback", prior.feedback], ["skill_trials", prior.skillTrials]] as const) {
            const relink = deps.db.prepare<{ id: string; trace: string }>(
              `UPDATE ${table} SET trace_id=@trace WHERE id=@id AND trace_id IS NULL`,
            );
            for (const id of (refIds as string[] | undefined) ?? []) relink.run({ id, trace: trace.id });
          }
        } else if (row.ref_kind === "policy") {
          const policy = deps.repos.policies.getById(row.ref_id as PolicyId);
          if (policy) deps.repos.policies.upsert({ ...policy, status: prior.status as typeof policy.status, updatedAt: ts } as typeof policy);
        } else if (row.ref_kind === "skill") {
          deps.repos.skills.setStatus(row.ref_id as SkillId, prior.status as "candidate" | "active", ts);
        } else if (row.ref_kind === "world_model") {
          deps.repos.worldModel.setStatus(row.ref_id as WorldModelId, "active", ts);
        }
        markRestored.run({ id: row.id, ts });
        restored++;
      }
    });
    return { restored };
  }

  return { curate, remember, tidy, restore };
}

function memoryTags(kind: MemoryKind, text: string): string[] {
  return [...new Set([MEMORY_TAG, `${MEMORY_KIND_TAG_PREFIX}${kind}`, ...extractTags(text)])].sort();
}

function sameOwner(row: TraceRow, ns: RuntimeNamespace): boolean {
  const owner = ownerFromNamespace(ns);
  return row.ownerAgentKind === owner.ownerAgentKind &&
    row.ownerProfileId === owner.ownerProfileId &&
    (row.ownerWorkspaceId ?? null) === (owner.ownerWorkspaceId ?? null);
}

function clipTidy(text: string): string {
  const clean = text.replace(/\s+\n/g, "\n").trim();
  return clean.length <= 700 ? clean : `${clean.slice(0, 690)} …`;
}

function stableKey(input: string): string {
  // FNV-1a, 2×32-bit — a stable, dependency-free id fragment.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

function serializeTrace(row: TraceRow): Record<string, unknown> {
  return {
    ...row,
    vecSummary: row.vecSummary ? toBlob(row.vecSummary)!.toString("base64") : null,
    vecAction: row.vecAction ? toBlob(row.vecAction)!.toString("base64") : null,
  };
}

function deserializeTrace(raw: Record<string, unknown>): TraceRow {
  const vec = (v: unknown): EmbeddingVector | null =>
    typeof v === "string" ? fromBlob(Buffer.from(v, "base64")) : null;
  return {
    ...(raw as unknown as TraceRow),
    vecSummary: vec(raw.vecSummary),
    vecAction: vec(raw.vecAction),
  };
}
