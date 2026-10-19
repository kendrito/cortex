import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RuntimeNamespace } from "../../agent-contract/dto.js";
import { createMemoryCurator, MEMORY_TAG, type MemoryCurator } from "../../core/curation/curator.js";
import {
  applyGate,
  buildSalienceUserMessage,
  hasStandingCue,
  heuristicSalience,
  SALIENCE_OP,
  TIDY_OP,
} from "../../core/curation/salience.js";
import { maskSecretText } from "../../core/logger/redact.js";
import { rootLogger } from "../../core/logger/index.js";
import type { LlmClient } from "../../core/llm/types.js";
import { fakeEmbedder } from "../helpers/fake-embedder.js";
import { fakeLlm, throwingLlm } from "../helpers/fake-llm.js";
import { makeTmpDb, type TmpDbHandle } from "../helpers/tmp-db.js";

const ns: RuntimeNamespace = { agentKind: "cortex", profileId: "web-project-a", workspaceId: "ws-a" };
const other: RuntimeNamespace = { agentKind: "cortex", profileId: "web-project-b", workspaceId: "ws-b" };

const taskChatter = [
  { userText: "Count the .md files in the workspace and tell me the number.", agentText: "There are 2 Markdown files.", toolNames: ["glob", "glob"] },
  { userText: "now list the top-level files", agentText: "amber-moon-7429.txt, notes.md, README.md", toolNames: ["glob"] },
];

let tmp: TmpDbHandle;
let prompts: string[];

function curatorWith(llm: LlmClient | null): MemoryCurator {
  return createMemoryCurator({
    db: tmp.db,
    repos: tmp.repos,
    embedder: fakeEmbedder({ dimensions: 16 }),
    llm,
    log: rootLogger.child({ channel: "test.curation" }),
  });
}

function salienceLlm(answer: (payload: { existing_memories: Array<{ id: string; text: string }> }) => unknown): LlmClient {
  return fakeLlm({
    completeJson: {
      [SALIENCE_OP]: (input: unknown) => {
        const messages = input as Array<{ role: string; content: string }>;
        const user = messages.find((m) => m.role === "user")!.content;
        prompts.push(messages.map((m) => m.content).join("\n"));
        return answer(JSON.parse(user));
      },
    },
  });
}

function memoryRows(): Array<{ id: string; summary: string; tags: string[]; reflection: string | null; priority: number; ownerProfileId?: string }> {
  return tmp.repos.traces.list({ limit: 100 }).map((r) => ({
    id: r.id,
    summary: r.summary ?? "",
    tags: r.tags,
    reflection: r.reflection,
    priority: r.priority,
    ownerProfileId: r.ownerProfileId,
  }));
}

beforeEach(() => {
  tmp = makeTmpDb({ agent: "cortex" });
  prompts = [];
});

afterEach(() => tmp.cleanup());

describe("selective memory curation", () => {
  it("stores nothing when the model finds nothing worth remembering", async () => {
    const result = await curatorWith(salienceLlm(() => ({ memories: [] }))).curate({
      namespace: ns, agent: "cortex", exchange: taskChatter, minImportance: 3,
    });
    expect(result.decision).toBe("llm");
    expect(result.written).toEqual([]);
    expect(tmp.repos.traces.list({ limit: 10 })).toHaveLength(0);
    expect(tmp.repos.episodes.list({ limit: 10 })).toHaveLength(0);
  });

  it("stores only items at or above the importance threshold, as compact memory rows", async () => {
    const result = await curatorWith(salienceLlm(() => ({
      memories: [
        { text: "User prefers pnpm over npm in every repository.", kind: "preference", importance: 4, stable: true },
        { text: "The workspace has 2 Markdown files.", kind: "fact", importance: 2, stable: false },
        { text: "Currently debugging the login page.", kind: "fact", importance: 3, stable: false },
      ],
    }))).curate({ namespace: ns, agent: "cortex", exchange: taskChatter, minImportance: 3 });

    expect(result.written.map((w) => w.text)).toEqual(["User prefers pnpm over npm in every repository."]);
    expect(result.dropped.map((d) => d.reason)).toEqual(["importance 2 < 3", "not stable"]);
    const rows = memoryRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tags).toEqual(expect.arrayContaining([MEMORY_TAG, "memory:preference", "npm"]));
    expect(rows[0]!.priority).toBeCloseTo(0.8);
    // One closed "memory book" episode, excluded from reward/reflection scans.
    const [episode] = tmp.repos.episodes.list({ limit: 10 });
    expect(episode).toMatchObject({ status: "closed", meta: expect.objectContaining({ lightweightMemory: true, curatedMemory: true }) });
  });

  it("updates a superseded memory instead of adding a duplicate", async () => {
    const curator = curatorWith(salienceLlm(() => ({
      memories: [{ text: "User prefers pnpm over npm in every repository.", kind: "preference", importance: 4, stable: true }],
    })));
    await curator.curate({ namespace: ns, agent: "cortex", exchange: [{ userText: "always use pnpm please", agentText: "ok" }], minImportance: 3 });
    const first = memoryRows();
    expect(first).toHaveLength(1);

    // Without an embedder the gate is shown the most recent memories instead.
    const embedderless = createMemoryCurator({
      db: tmp.db,
      repos: tmp.repos,
      embedder: null,
      llm: salienceLlm((payload) => ({
        memories: [{ text: "User now prefers bun over pnpm for new repositories.", kind: "preference", importance: 4, stable: true, supersedes: payload.existing_memories[0]!.id }],
      })),
      log: rootLogger,
    });
    const result = await embedderless.curate({
      namespace: ns, agent: "cortex", exchange: [{ userText: "actually from now on use bun for new repos", agentText: "noted" }], minImportance: 3,
    });
    expect(result.written).toEqual([expect.objectContaining({ action: "update", id: first[0]!.id, replaced: "User prefers pnpm over npm in every repository." })]);
    const rows = memoryRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.summary).toBe("User now prefers bun over pnpm for new repositories.");
    expect(rows[0]!.reflection).toBe("Previously: User prefers pnpm over npm in every repository.");
  });

  it("merges an exact duplicate by similarity and never crosses project owners", async () => {
    const fact = { memories: [{ text: "Deploys go through the staging VPS first.", kind: "decision", importance: 4, stable: true }] };
    const curator = curatorWith(salienceLlm(() => fact));
    const exchange = [{ userText: "we decided deploys always go through staging first", agentText: "ok" }];
    await curator.curate({ namespace: ns, agent: "cortex", exchange, minImportance: 3 });
    const again = await curator.curate({ namespace: ns, agent: "cortex", exchange, minImportance: 3 });
    expect(again.written[0]!.action).toBe("update");
    await curator.curate({ namespace: other, agent: "cortex", exchange, minImportance: 3 });
    const rows = memoryRows();
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.ownerProfileId)).size).toBe(2);
  });

  it("falls back to the explicit-cue heuristic when the model fails — never to storing everything", async () => {
    const curator = curatorWith(throwingLlm(new Error("no active route")));
    const chatter = await curator.curate({ namespace: ns, agent: "cortex", exchange: taskChatter, minImportance: 3 });
    expect(chatter).toMatchObject({ decision: "heuristic", written: [] });
    expect(memoryRows()).toHaveLength(0);

    const cue = await curator.curate({
      namespace: ns,
      agent: "cortex",
      exchange: [...taskChatter, { userText: "Thanks. From now on, never push to main without asking me.", agentText: "Understood." }],
      minImportance: 3,
    });
    expect(cue.decision).toBe("heuristic");
    expect(cue.written.map((w) => w.text)).toEqual(["From now on, never push to main without asking me."]);
    expect(memoryRows()).toHaveLength(1);
  });

  it("uses the heuristic without a model and skips trivial batches without calling one", async () => {
    expect(await curatorWith(null).curate({ namespace: ns, agent: "cortex", exchange: taskChatter, minImportance: 3 }))
      .toMatchObject({ decision: "heuristic", written: [] });
    const llm = salienceLlm(() => ({ memories: [] }));
    const skipped = await curatorWith(llm).curate({
      namespace: ns, agent: "cortex", exchange: [{ userText: "thanks!", agentText: "You're welcome." }], minImportance: 3,
    });
    expect(skipped.decision).toBe("skipped");
    expect(prompts).toHaveLength(0);
  });

  it("keeps credentials out of the prompt and out of the store", async () => {
    const key = "sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef";
    const gh = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const curator = curatorWith(salienceLlm(() => ({
      memories: [
        { text: `The OpenRouter key is ${key}`, kind: "environment", importance: 5, stable: true },
        { text: "OpenRouter is the user's model provider.", kind: "environment", importance: 3, stable: true },
      ],
    })));
    const result = await curator.curate({
      namespace: ns,
      agent: "cortex",
      exchange: [{ userText: `my key is ${key} and token=${gh}; remember OpenRouter is my provider`, agentText: `Set OPENROUTER_API_KEY=${key}` }],
      minImportance: 3,
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain(key);
    expect(prompts[0]).not.toContain(gh);
    expect(result.written.map((w) => w.text)).toEqual(["OpenRouter is the user's model provider."]);
    expect(JSON.stringify(memoryRows())).not.toContain("sk-or-v1");
    expect(await curator.remember({ namespace: ns, agent: "cortex", text: `password: hunter22hunter` })).toBeNull();
  });

  it("stores explicit memories through remember() with dedupe", async () => {
    const curator = curatorWith(null);
    const first = await curator.remember({ namespace: ns, agent: "cortex", text: "User's GPU is an RTX 4070 SUPER with 12 GB.", kind: "environment" });
    const second = await curator.remember({ namespace: ns, agent: "cortex", text: "User's GPU is an RTX 4070 SUPER with 12 GB.", kind: "environment" });
    expect(first?.action).toBe("insert");
    expect(second).toMatchObject({ action: "update", id: first!.id });
    expect(memoryRows()).toHaveLength(1);
  });

  it("tidy archives low-value rows reversibly and a dry run changes nothing", async () => {
    const curator = curatorWith(fakeLlm({
      completeJson: {
        [SALIENCE_OP]: { memories: [{ text: "User wants commits only when asked.", kind: "instruction", importance: 5, stable: true }] },
        [TIDY_OP]: (input: unknown) => {
          const messages = input as Array<{ role: string; content: string }>;
          const { entries } = JSON.parse(messages.find((m) => m.role === "user")!.content) as { entries: Array<{ idx: number; text: string }> };
          return {
            scores: entries.map((e) => /commits/.test(e.text)
              ? { idx: e.idx, importance: 5, keep: true, reason: "standing rule" }
              : { idx: e.idx, importance: 1, keep: false, reason: "tool step" }),
          };
        },
      },
    }));
    await curator.curate({ namespace: ns, agent: "cortex", exchange: [{ userText: "only commit when I ask", agentText: "ok" }], minImportance: 3 });
    // A raw low-value trace, as the old store-everything path wrote it.
    const [memory] = tmp.repos.traces.list({ limit: 1 });
    tmp.repos.traces.insert({ ...memory!, id: "tr_noise", userText: "", agentText: "", summary: "Requested a glob listing of all files.", tags: ["shell"] });

    const dry = await curator.tidy({ dryRun: true, minImportance: 3 });
    expect(dry).toMatchObject({ dryRun: true, batchId: null, scored: 2 });
    expect(dry.archived.map((a) => a.refId)).toEqual(["tr_noise"]);
    expect(tmp.repos.traces.list({ limit: 10 })).toHaveLength(2);

    const real = await curator.tidy({ dryRun: false, minImportance: 3 });
    expect(real.before.trace).toBe(2);
    expect(real.after.trace).toBe(1);
    expect(tmp.repos.traces.getById("tr_noise" as never)).toBeNull();

    expect(await curator.restore(real.batchId!)).toEqual({ restored: 1 });
    expect(tmp.repos.traces.getById("tr_noise" as never)?.summary).toBe("Requested a glob listing of all files.");
    expect(tmp.repos.traces.getById("tr_noise" as never)?.vecSummary?.length).toBe(16);
  });

  it("restore re-links feedback that pointed at an archived trace", async () => {
    const curator = curatorWith(fakeLlm({
      completeJson: {
        [TIDY_OP]: (input: unknown) => {
          const messages = input as Array<{ role: string; content: string }>;
          const { entries } = JSON.parse(messages.find((m) => m.role === "user")!.content) as { entries: Array<{ idx: number }> };
          return { scores: entries.map((e) => ({ idx: e.idx, importance: 1, keep: false, reason: "noise" })) };
        },
      },
    }));
    const written = await curator.remember({ namespace: ns, agent: "cortex", text: "Requested a glob listing of all files." });
    const trace = tmp.repos.traces.getById(written!.id as never)!;
    tmp.db.prepare(
      "INSERT INTO feedback (id, ts, episode_id, trace_id, channel, polarity) VALUES ('fb_1', 1, @ep, @tr, 'explicit', 'positive')",
    ).run({ ep: trace.episodeId, tr: trace.id });
    const linked = (): unknown => (tmp.db.prepare("SELECT trace_id FROM feedback WHERE id='fb_1'").get() as { trace_id: unknown }).trace_id;

    const real = await curator.tidy({ dryRun: false, minImportance: 3 });
    expect(real.archived).toHaveLength(1);
    expect(linked()).toBeNull();
    expect(await curator.restore(real.batchId!)).toEqual({ restored: 1 });
    expect(linked()).toBe(trace.id);
  });

  it("tidy refuses to run without a model and archives nothing when scoring fails", async () => {
    await expect(curatorWith(null).tidy({ dryRun: false, minImportance: 3 })).rejects.toThrow(/model/);
    await curatorWith(null).remember({ namespace: ns, agent: "cortex", text: "User works on Windows 11." });
    const result = await curatorWith(throwingLlm(new Error("boom"))).tidy({ dryRun: false, minImportance: 3 });
    expect(result).toMatchObject({ scored: 0, unscored: 1, batchId: null });
    expect(tmp.repos.traces.list({ limit: 10 })).toHaveLength(1);
  });
});

describe("salience helpers", () => {
  it("masks common credentials", () => {
    for (const secret of [
      "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "AKIAABCDEFGHIJKLMNOP",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123",
      "password=supersecret123",
    ]) {
      expect(maskSecretText(`value ${secret} end`).text).not.toContain(secret);
    }
    expect(maskSecretText("dritollc@example.com prefers dark mode").changed).toBe(false);
  });

  it("omits tool output and long code from the prompt", () => {
    const code = "```ts\n" + Array.from({ length: 30 }, (_, i) => `line${i}`).join("\n") + "\n```";
    const message = buildSalienceUserMessage({
      exchange: [{ userText: `fix this ${code}`, agentText: "done", toolNames: ["shell", "shell", "edit"] }],
      related: [],
    });
    expect(message).toContain("[code block, 31 lines omitted]");
    expect(message).not.toContain("line29");
    expect(JSON.parse(message).exchange[0].tools).toEqual(["shell", "edit"]);
  });

  it("keeps the prompt within its budget when an older turn meets a nearly spent budget", () => {
    const turn = (user: number, agent: number) => ({ userText: "u".repeat(user), agentText: "a".repeat(agent) });
    // Newest three turns spend 9,600 of 12,000; the fourth leaves 10 chars for the oldest, very long turn.
    const message = buildSalienceUserMessage({
      exchange: [turn(50_000, 50_000), turn(1_500, 890), turn(2_000, 1_200), turn(2_000, 1_200), turn(2_000, 1_200)],
      related: [],
    });
    const sent = (JSON.parse(message).exchange as Array<{ user: string; assistant: string }>)
      .reduce((n, t) => n + t.user.length + t.assistant.length, 0);
    expect(sent).toBeLessThanOrEqual(12_000);
  });

  it("detects standing cues and ignores questions", () => {
    expect(hasStandingCue("From now on use tabs")).toBe(true);
    expect(hasStandingCue("count the md files")).toBe(false);
    expect(heuristicSalience([{ userText: "Do you remember what my GPU is?", agentText: "" }])).toEqual([]);
    expect(applyGate([{ text: "ok", kind: "fact", importance: 5, stable: true }], 3).kept).toEqual([]);
  });
});
