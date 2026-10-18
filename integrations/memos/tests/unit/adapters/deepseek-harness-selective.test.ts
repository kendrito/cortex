import { describe, expect, it, vi } from "vitest";

import type { MemoryCore } from "../../../agent-contract/memory-core.js";
import {
  createDeepSeekHarnessBridge,
  type CaptureMode,
  type DshSessionLike,
  type DshUserMessageLike,
} from "../../../adapters/deepseek-harness/bridge.js";
import type { CurateInput } from "../../../core/curation/curator.js";

function userMessage(text: string): DshUserMessageLike {
  return { id: `user-${text}`, role: "user", content: [{ type: "text", text }], source: { kind: "user" } };
}

function makeCore() {
  const curateMemories = vi.fn(async (input: CurateInput) => ({
    decision: "llm" as const,
    kept: [],
    dropped: [],
    written: [],
    exchange: input.exchange,
  }));
  const core = {
    init: vi.fn(async () => undefined),
    shutdown: vi.fn(async () => undefined),
    openSession: vi.fn(async ({ sessionId }) => sessionId ?? "s"),
    closeSession: vi.fn(async () => undefined),
    openEpisode: vi.fn(async () => "episode"),
    prepareTurn: vi.fn(async () => ({ sessionId: "s", episodeId: "e" })),
    onTurnEnd: vi.fn(async () => ({ traceId: "t", episodeId: "e" })),
    searchMemory: vi.fn(async (query) => ({ query, hits: [], injectedContext: "", tierLatencyMs: { tier1: 0, tier2: 0, tier3: 0 } })),
    recordToolOutcome: vi.fn(),
    curateMemories,
  } as unknown as MemoryCore;
  return { core, curateMemories };
}

const route = { provider: "openrouter", model: "openai/gpt-test" };

function makeBridge(core: MemoryCore, mode: CaptureMode, routes: string[] = [], maxWaitMs = 60_000) {
  let now = 1_000;
  return createDeepSeekHarnessBridge({
    core,
    profileId: "web",
    recallEnabled: false,
    captureEnabled: true,
    captureMode: mode,
    selectiveCapture: { minImportance: 3, batchTurns: 3, maxWaitMs },
    recallTimeoutMs: 1_000,
    contextMaxChars: 2_000,
    now: () => now++,
    runWithLlmRoute: (r, operation) => {
      routes.push(`${r.provider}/${r.model}`);
      return operation();
    },
    createRecallMessage: userMessage,
  });
}

async function runTurn(
  bridge: ReturnType<typeof makeBridge>,
  session: DshSessionLike,
  turn: number,
  text: string,
): Promise<void> {
  bridge.onSessionEvent(session, { type: "turn/start", seq: turn * 10, time: turn * 100, data: { turn } });
  const prompt = userMessage(text);
  await bridge.beforeStep({
    agent: { id: session.id, session, options: route },
    messages: [prompt],
    turn,
    step: 1,
    signal: new AbortController().signal,
  }, async () => ({ kind: "enter", messages: [prompt] }));
  bridge.onSessionEvent(session, { type: "tool/call", seq: turn * 10 + 1, time: turn * 100 + 1, data: { turn, callId: `c${turn}`, name: "glob", arguments: "{}" } });
  bridge.onSessionEvent(session, {
    type: "assistant/message",
    seq: turn * 10 + 2,
    time: turn * 100 + 2,
    data: { turn, message: { content: [{ type: "text", text: `answer ${turn}` }] } },
  });
  bridge.onSessionEvent(session, { type: "turn/end", seq: turn * 10 + 3, time: turn * 100 + 3, data: { turn, reason: { kind: "completed" } } });
  await bridge.checkpointSession(session);
}

describe("selective capture in the Cortex bridge", () => {
  it("never writes raw turns and batches the salience pass", async () => {
    const { core, curateMemories } = makeCore();
    const routes: string[] = [];
    const bridge = makeBridge(core, "selective", routes);
    const session: DshSessionLike = { id: "sel-1", header: { cwd: "/work/app" } };

    await runTurn(bridge, session, 1, "count the md files");
    await runTurn(bridge, session, 2, "now list the top-level files");
    expect(curateMemories).not.toHaveBeenCalled();
    expect(bridge.pendingTurnCount(session)).toBe(2);

    await runTurn(bridge, session, 3, "and read the README");
    expect(curateMemories).toHaveBeenCalledTimes(1);
    const input = curateMemories.mock.calls[0]![0];
    expect(input.exchange.map((t) => t.userText)).toEqual([
      "count the md files",
      "now list the top-level files",
      "and read the README",
    ]);
    expect(input.exchange[0]).toMatchObject({ agentText: "answer 1", toolNames: ["glob"] });
    expect(input.minImportance).toBe(3);
    expect(routes).toContain("openrouter/openai/gpt-test");
    expect(core.onTurnEnd).not.toHaveBeenCalled();
    expect(core.prepareTurn).not.toHaveBeenCalled();
    expect(core.recordToolOutcome).not.toHaveBeenCalled();
    await bridge.dispose();
  });

  it("curates at once when the user states something standing", async () => {
    const { core, curateMemories } = makeCore();
    const bridge = makeBridge(core, "selective");
    const session: DshSessionLike = { id: "sel-2", header: { cwd: "/work/app" } };
    await runTurn(bridge, session, 1, "From now on, always answer in English.");
    expect(curateMemories).toHaveBeenCalledTimes(1);
    await bridge.dispose();
  });

  it("curates what is left when the session ends or the plugin stops", async () => {
    const { core, curateMemories } = makeCore();
    const bridge = makeBridge(core, "selective");
    const a: DshSessionLike = { id: "sel-3", header: { cwd: "/work/app" } };
    const b: DshSessionLike = { id: "sel-4", header: { cwd: "/work/other" } };
    await runTurn(bridge, a, 1, "fix the failing test");
    await runTurn(bridge, b, 1, "rename the variable");
    expect(curateMemories).not.toHaveBeenCalled();
    await bridge.finishSession(a);
    expect(curateMemories).toHaveBeenCalledTimes(1);
    await bridge.dispose();
    expect(curateMemories).toHaveBeenCalledTimes(2);
    expect(curateMemories.mock.calls[1]![0].exchange[0]!.userText).toBe("rename the variable");
  });

  it("curates a quiet open session once its batch is old enough", async () => {
    const { core, curateMemories } = makeCore();
    const bridge = makeBridge(core, "selective", [], 25);
    const session: DshSessionLike = { id: "sel-5", header: { cwd: "/work/app" } };
    await runTurn(bridge, session, 1, "rename the helper");
    expect(curateMemories).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(curateMemories).toHaveBeenCalledTimes(1), { timeout: 1_000 });
    expect(bridge.pendingTurnCount(session)).toBe(0);
    await bridge.dispose();
    expect(curateMemories).toHaveBeenCalledTimes(1);
  });

  it("keeps the original store-every-turn path in `all` mode and stores nothing in `off`", async () => {
    const all = makeCore();
    const allBridge = makeBridge(all.core, "all");
    await runTurn(allBridge, { id: "all-1", header: { cwd: "/work/app" } }, 1, "count the md files");
    expect(all.core.onTurnEnd).toHaveBeenCalledTimes(1);
    expect(all.curateMemories).not.toHaveBeenCalled();
    await allBridge.dispose();

    const off = makeCore();
    const offBridge = makeBridge(off.core, "off");
    const session: DshSessionLike = { id: "off-1", header: { cwd: "/work/app" } };
    await runTurn(offBridge, session, 1, "From now on, always answer in English.");
    await offBridge.finishSession(session);
    expect(off.core.onTurnEnd).not.toHaveBeenCalled();
    expect(off.curateMemories).not.toHaveBeenCalled();
    await offBridge.dispose();
  });
});
