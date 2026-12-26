import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import { setupProjectsPlugin } from "./index.ts";
import { assertStrictJsonValue } from "./rpc-sanitize.ts";
import { ProjectStore } from "./store.ts";

function prop(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

function readStr(value: unknown, key: string): string {
  const v = prop(value, key);
  return typeof v === "string" ? v : "";
}

function readNum(value: unknown, key: string): number {
  const v = prop(value, key);
  return typeof v === "number" ? v : 0;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SimSession {
  id: string;
  title: string;
  deleted: boolean;
  prompts: string[];
  synthetics: string[];
  model?: { providerID: string; id: string; variant?: string };
}

function createSimulationHarness(repoDir: string) {
  let nextId = 1;
  let clock = 1_798_000_000_000;
  const sessions = new Map<string, SimSession>();
  const tools = new Map<string, (input: unknown, ctx: Record<string, unknown>) => Promise<{ content: string }>>();
  const rpcHandlers = new Map<string, (input: unknown, ctx: { signal: AbortSignal; error: (t: string, m: string, d: unknown) => unknown }) => Promise<unknown>>();
  const emittedEvents: Array<{ name: string; data: unknown }> = [];
  const sessionHooks = new Map<string, (event: unknown) => Promise<void> | void>();
  const toolHooks = new Map<string, (event: unknown) => Promise<void> | void>();
  const eventQueue: unknown[] = [];
  let eventResolver: (() => void) | undefined;

  const pushEvent = (ev: unknown) => {
    eventQueue.push(ev);
    if (eventResolver) {
      const r = eventResolver;
      eventResolver = undefined;
      r();
    }
  };

  const fakeCtx = {
    app: { version: "2.6.7" },
    location: {
      directory: repoDir,
      project: { id: "proj_sim", directory: repoDir, canonical: repoDir },
    },
    options: {},
    agent: {
      transform: async () => ({ dispose: async () => undefined }),
    },
    command: {
      transform: async () => ({ dispose: async () => undefined }),
    },
    tool: {
      transform: async (cb: (editor: { add: (def: { name: string; execute: (i: unknown, c: Record<string, unknown>) => Promise<{ content: string }> }) => void }) => void) => {
        cb({
          add(def) {
            tools.set(def.name, def.execute);
          },
        });
        return { dispose: async () => undefined };
      },
      hook: async (name: string, cb: (event: unknown) => Promise<void> | void) => {
        toolHooks.set(name, cb);
        return { dispose: async () => undefined };
      },
    },
    session: {
      create: async (input?: { title?: string; model?: { providerID: string; id: string; variant?: string } }) => {
        const id = `ses_sim_${nextId++}`;
        sessions.set(id, {
          id,
          title: input?.title ?? "Untitled",
          deleted: false,
          prompts: [],
          synthetics: [],
          model: input?.model,
        });
        return { id, title: input?.title ?? "Untitled" };
      },
      get: async (input: { sessionID: string }) => {
        const s = sessions.get(input.sessionID);
        if (!s || s.deleted) throw new Error("SessionNotFound");
        return { id: s.id, title: s.title, model: s.model };
      },
      context: async (input: { sessionID: string }) => {
        const s = sessions.get(input.sessionID);
        if (!s || s.deleted) throw new Error("SessionNotFound");
        return s.prompts.map((text, idx) => ({
          id: `msg_${idx}`,
          type: "user",
          text,
          time: { created: clock },
        }));
      },
      prompt: async (input: { sessionID: string; text: string }) => {
        const s = sessions.get(input.sessionID);
        if (!s || s.deleted) throw new Error("SessionNotFound");
        s.prompts.push(input.text);
        return { id: `in_${nextId++}` };
      },
      synthetic: async (input: { sessionID: string; text: string }) => {
        const s = sessions.get(input.sessionID);
        if (!s || s.deleted) throw new Error("SessionNotFound");
        s.synthetics.push(input.text);
        return { id: `syn_${nextId++}` };
      },
      interrupt: async () => ({ interrupted: true }),
      remove: async (input: { sessionID: string }) => {
        const s = sessions.get(input.sessionID);
        if (s) s.deleted = true;
      },
      switchModel: async (input: { sessionID: string; model: { providerID: string; id: string; variant?: string } }) => {
        const s = sessions.get(input.sessionID);
        if (!s || s.deleted) throw new Error("SessionNotFound");
        s.model = input.model;
      },
      instructions: {
        entry: {
          put: async () => undefined,
          list: async () => [],
          remove: async () => undefined,
        },
      },
      form: {
        list: async () => [],
        create: async () => ({ id: `form_${nextId++}` }),
        get: async () => ({ id: "form_1" }),
        reply: async () => undefined,
        cancel: async () => undefined,
      },
      hook: async (name: string, cb: (event: unknown) => Promise<void> | void) => {
        sessionHooks.set(name, cb);
        return { dispose: async () => undefined };
      },
    },
    permission: {
      list: async () => [],
      reply: async () => undefined,
    },
    worktree: {
      create: async () => ({ directory: repoDir }),
      remove: async () => undefined,
    },
    experimental: {
      automation: {
        list: async () => [],
        create: async () => ({ id: "auto_1", name: "a", enabled: true }),
        delete: async () => undefined,
      },
    },
    rpc: {
      register: async (_def: unknown, handlers: Record<string, (i: unknown, c: { signal: AbortSignal; error: (t: string, m: string, d: unknown) => unknown }) => Promise<unknown>>) => {
        for (const [k, v] of Object.entries(handlers)) {
          rpcHandlers.set(k, v);
        }
        return {
          dispose: async () => undefined,
          events: {
            emit: async (name: string, data: unknown) => {
              assertStrictJsonValue(data, `event.${name}`);
              emittedEvents.push({ name, data });
            },
          },
        };
      },
    },
    event: {
      subscribe: (opts?: { signal?: AbortSignal }) => ({
        [Symbol.asyncIterator]() {
          return {
            async next() {
              while (eventQueue.length === 0) {
                if (opts?.signal?.aborted) return { done: true, value: undefined };
                await new Promise<void>((resolve) => {
                  eventResolver = resolve;
                  opts?.signal?.addEventListener("abort", () => resolve(), { once: true });
                });
              }
              return { done: false, value: eventQueue.shift() };
            },
          };
        },
      }),
    },
  };

  const callRpc = async (method: string, input: unknown): Promise<unknown> => {
    const handler = rpcHandlers.get(method);
    assert.ok(handler, `Missing RPC handler ${method}`);
    const ac = new AbortController();
    const out = await handler(input, {
      signal: ac.signal,
      error: (type, message, data) => ({ __rpcError: true, type, message, data }),
    });
    assertStrictJsonValue(out, `rpc.${method}`);
    return out;
  };

  const callTool = async (name: string, input: unknown, sessionID: string): Promise<string> => {
    const fn = tools.get(name);
    assert.ok(fn, `Missing tool ${name}`);
    const res = await fn(input, { sessionID, messageID: `msg_${nextId++}` });
    return res.content;
  };

  return {
    ctx: fakeCtx,
    sessions,
    emittedEvents,
    sessionHooks,
    toolHooks,
    pushEvent,
    callRpc,
    callTool,
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

test("deterministic multi-project simulation: DAGs, maxConcurrentThreads, 429, collisions, snooze, loops, role guard, session recovery, and strict JSON", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "loom-sim-"));
  const statePath = path.join(tmpDir, "state.json");
  const harness = createSimulationHarness(tmpDir);
  const rand = createMulberry32(0x5eed2026);
  const store = new ProjectStore(statePath);

  const cleanup = await setupProjectsPlugin(
    // safe: simulation harness implements the subset of Plugin.Context exercised by setupProjectsPlugin
    harness.ctx as unknown as Plugin.Context,
    store,
    {
      now: harness.now,
      prWatcherIntervalMs: 600_000,
      snoozeCheckIntervalMs: 600_000,
    },
  );

  try {
    const createA = await harness.callRpc("createProject", {
      name: "Alpha",
      directory: tmpDir,
      goal: "Sim project A",
    });
    const projAId = readStr(prop(prop(createA, "snapshot"), "project"), "id");
    const coordA = readStr(prop(prop(createA, "snapshot"), "project"), "coordinatorSessionID");

    const createB = await harness.callRpc("createProject", {
      name: "Beta",
      directory: tmpDir,
      goal: "Sim project B",
    });
    const projBId = readStr(prop(prop(createB, "snapshot"), "project"), "id");

    await harness.callRpc("updateProject", {
      projectID: projAId,
      maxConcurrentThreads: 2,
      autoEscalateTier: true,
      modelTiers: {
        fast: "opencode/deepseek-v4.1-flash-free#high",
        standard: "google-ai-plan/gemini-helium",
        heavy: "google-ai-plan/gemini-4-neon#high",
      },
    });

    // Spawn a diamond DAG of 4 threads (t1 -> [t2, t3] -> t4) plus 2 extra threads under maxConcurrentThreads=2
    const t1 = prop(await harness.callRpc("spawnThread", { projectID: projAId, title: "Root", prompt: "Step 1", tier: "fast" }), "thread");
    const t1Id = readStr(t1, "id");
    const t1Ses = readStr(t1, "sessionID");

    const tExtra = prop(await harness.callRpc("spawnThread", { projectID: projAId, title: "Parallel", prompt: "Extra", tier: "standard" }), "thread");
    const tExtraId = readStr(tExtra, "id");
    const tExtraSes = readStr(tExtra, "sessionID");

    const t2 = prop(await harness.callRpc("spawnThread", { projectID: projAId, title: "Branch L", prompt: "Left", dependsOn: [t1Id] }), "thread");
    const t2Id = readStr(t2, "id");
    const t3 = prop(await harness.callRpc("spawnThread", { projectID: projAId, title: "Branch R", prompt: "Right", dependsOn: [t1Id] }), "thread");
    const t3Id = readStr(t3, "id");
    const t4 = prop(await harness.callRpc("spawnThread", { projectID: projAId, title: "Join", prompt: "Merge", dependsOn: [t2Id, t3Id] }), "thread");
    const t4Id = readStr(t4, "id");

    assert.equal(readStr(t1, "status"), "working");
    assert.equal(readStr(tExtra, "status"), "working");
    assert.equal(readStr(t2, "status"), "queued");
    assert.equal(readStr(t3, "status"), "queued");
    assert.equal(readStr(t4, "status"), "queued");

    // Role guard: worker cannot invoke coordinator-only tools
    const workerDeny = await harness.callTool("project_spawn_thread", { title: "Rogue", prompt: "Nope" }, t1Ses);
    assert.match(workerDeny, /Coordinator|Coordinador/i);

    // Simulate shared-dir edit collision between t1 and tExtra
    const toolBefore = harness.toolHooks.get("execute.before");
    assert.ok(toolBefore);
    await toolBefore({ tool: "edit", sessionID: t1Ses, input: { path: path.join(tmpDir, "shared.ts") } });
    await toolBefore({ tool: "edit", sessionID: tExtraSes, input: { path: path.join(tmpDir, "shared.ts") } });
    const dismissed = await harness.callRpc("resolveCollision", { threadID: tExtraId, action: "dismiss", otherThreadID: t1Id });
    assert.ok(prop(dismissed, "thread"));

    // Rate-limit tExtra (429) -> frees slot while rateLimitedUntil is in the future
    const retryHook = harness.sessionHooks.get("retry");
    assert.ok(retryHook);
    await retryHook({
      sessionID: tExtraSes,
      error: { type: "rate_limit", message: "429 Too Many Requests", status: 429 },
      attempt: 1,
      decision: { retry: true, delay: 30_000 },
    });

    // Complete t1 -> t2 & t3 should drain (respecting maxConcurrentThreads=2 excluding rate-limited tExtra)
    await harness.callRpc("setThreadStatus", { threadID: t1Id, status: "resolved", subtitle: "Done" });
    const afterT1 = await harness.callRpc("getProject", { projectID: projAId });
    const threadsAfterT1 = prop(prop(afterT1, "snapshot"), "threads");
    assert.ok(Array.isArray(threadsAfterT1));
    const workingNot429 = threadsAfterT1.filter(
      (th) => readStr(th, "status") === "working" && readNum(th, "rateLimitedUntil") <= harness.now(),
    );
    assert.ok(workingNot429.length <= 2, `Expected <=2 active non-429 slots, got ${workingNot429.length}`);

    // Complete t2 and t3 -> t4 should automatically unlock with fan-in context
    await harness.callRpc("setThreadStatus", { threadID: t2Id, status: "resolved", subtitle: "L done" });
    await harness.callRpc("setThreadStatus", { threadID: t3Id, status: "resolved", subtitle: "R done" });
    const afterJoin = await harness.callRpc("getProject", { projectID: projAId });
    const threadsAfterJoin = prop(prop(afterJoin, "snapshot"), "threads");
    assert.ok(Array.isArray(threadsAfterJoin));
    const t4After = threadsAfterJoin.find((th) => readStr(th, "id") === t4Id);
    assert.equal(readStr(t4After, "status"), "working");

    // Snooze & unsnooze t4
    const snoozed = await harness.callRpc("snoozeThread", { threadID: t4Id, durationMinutes: 30, note: "Check later" });
    assert.equal(readStr(prop(snoozed, "thread"), "status"), "snoozed");
    const unsnoozed = await harness.callRpc("unsnoozeThread", { threadID: t4Id });
    assert.equal(readStr(prop(unsnoozed, "thread"), "status"), "idle");

    // Delete session behind t4 and verify sendToThread recovers without 500 + strict JSON
    const t4Ses = readStr(t4After, "sessionID");
    const sesObj = harness.sessions.get(t4Ses);
    if (sesObj) sesObj.deleted = true;
    const timelineMissing = await harness.callRpc("getThreadTimeline", { threadID: t4Id, limit: 10 });
    assert.equal(prop(timelineMissing, "sessionMissing"), true);
    const recovered = await harness.callRpc("sendToThread", { threadID: t4Id, message: "Resume after delete" });
    assert.notEqual(readStr(prop(recovered, "thread"), "sessionID"), t4Ses);

    // Cross-project ping-pong A -> B -> A: first message awaits approval, then "always" allowlists the pair and B -> A is blocked by the loop guard
    const coordB = readStr(prop(prop(createB, "snapshot"), "project"), "coordinatorSessionID");
    const hop1 = await harness.callTool("project_message_project", { targetProjectNameOrID: projBId, message: "Ping" }, coordA);
    assert.match(hop1, /await|pendiente|aprobaci/i);
    const snapA = await harness.callRpc("getProject", { projectID: projAId });
    const pendingA = prop(prop(prop(snapA, "snapshot"), "project"), "pendingCrossProjectApprovals");
    assert.ok(Array.isArray(pendingA));
    const approvalID = readStr(pendingA[0], "id");
    assert.ok(approvalID);
    const decided = await harness.callRpc("decideCrossProjectMessage", { approvalID, decision: "always" });
    assert.equal(prop(decided, "delivered"), true);
    const hop2 = await harness.callTool("project_message_project", { targetProjectNameOrID: projAId, message: "Pong" }, coordB);
    assert.match(hop2, /bloquead|cycle|ciclo|loop/i);

    // Randomized strict-JSON RPC sweep across overview, usage, handoff, and cleanup
    for (let i = 0; i < 12; i += 1) {
      const pick = Math.floor(rand() * 4);
      if (pick === 0) await harness.callRpc("getWorkspaceOverview", {});
      else if (pick === 1) await harness.callRpc("getProjectUsage", { projectID: projAId });
      else if (pick === 2) await harness.callRpc("exportProjectHandoff", { projectID: projAId });
      else await harness.callRpc("listProjects", {});
    }
  } finally {
    await cleanup?.();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
