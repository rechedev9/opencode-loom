import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import { setupProjectsPlugin, type ProjectsPluginContext } from "./index.ts";
import { deriveThreadTransitionFromPr, parseGhPrViewOutput } from "./pr-watcher.ts";
import { ProjectsRpc } from "./rpc.ts";
import { ProjectStore } from "./store.ts";
import type { ProjectRecord, ThreadPrInfo, ThreadRecord } from "./types.ts";

type SessionInfo = Awaited<ReturnType<Plugin.Context["session"]["get"]>>;

type RpcHandlerMap = Record<
  string,
  (
    input: unknown,
    context: {
      signal: AbortSignal;
      error: (
        type: string,
        message: string,
        data?: unknown,
      ) => { __rpcError: true; type: string; message: string; data?: unknown };
    },
  ) => Promise<unknown>
>;

function makeSessionInfo(
  id: string,
  directory: string,
  options: {
    readonly title?: string;
    readonly model?: { providerID: string; id: string; variant?: string };
  } = {},
): SessionInfo {
  return {
    id,
    projectID: "proj_sys",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1000, updated: 1000 },
    location: { directory },
    ...(options.title !== undefined ? { title: options.title } : {}),
    ...(options.model ? { model: options.model } : {}),
  };
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "proj_1",
    name: "Alpha",
    goal: "Construir v0.5 PR watcher",
    directory: "C:\\Repos\\Alpha",
    coordinatorSessionID: "ses_coord_1",
    instructions: "Usa tests estrictos.",
    pinned: true,
    paused: false,
    contextItems: [],
    memory: [],
    artifacts: [],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeThread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "thr_1",
    projectID: "proj_1",
    sessionID: "ses_worker_1",
    title: "Worker Alpha",
    goal: "Implementar PR watcher",
    status: "working",
    subtitle: "Editando src/pr-watcher.ts",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makePrInfo(overrides: Partial<ThreadPrInfo> = {}): ThreadPrInfo {
  return {
    state: "OPEN",
    checkStatus: "unknown",
    mergeQueue: false,
    checkedAt: 1000,
    ...overrides,
  };
}

function createV05MockHarness(directory: string) {
  const sessions = new Map<string, SessionInfo>();
  const instructionsPuts: Array<{ sessionID: string; key: string; value: unknown }> = [];
  const synthetics: Array<{
    sessionID: string;
    description?: string | null;
    text: string;
    metadata?: Record<string, unknown>;
    delivery?: string | null;
    resume?: boolean | null;
  }> = [];
  const rpcEvents: Array<{ name: string; payload: unknown }> = [];
  const handlers: RpcHandlerMap = {};
  const toolHandlers = new Map<
    string,
    (input: unknown, context: Record<string, unknown>) => Promise<unknown>
  >();

  let closed = false;
  let waitingResolve: (() => void) | undefined;

  const rpcRegister: ProjectsPluginContext["rpc"]["register"] = async (
    definition,
    registeredHandlers,
  ) => {
    if (definition.id === ProjectsRpc.id) {
      for (const [name, fn] of Object.entries(registeredHandlers)) {
        if (typeof fn === "function") {
          handlers[name] = (input, context) =>
            Promise.resolve(Reflect.apply(fn, undefined, [input, context]));
        }
      }
    }
    return {
      dispose: async () => undefined,
      events: {
        emit: async (...args) => {
          const [name, payload] = args;
          rpcEvents.push({ name: String(name), payload });
        },
      },
    };
  };

  const subscribeEvents: ProjectsPluginContext["event"]["subscribe"] = (subOptions) => {
    const signal = subOptions?.signal;
    return {
      async *[Symbol.asyncIterator]() {
        while (!signal?.aborted && !closed) {
          await new Promise<void>((resolve) => {
            waitingResolve = resolve;
            signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      },
    };
  };

  const ctx: ProjectsPluginContext = {
    location: { directory },
    session: {
      create: async () => makeSessionInfo("ses_created_1", directory),
      get: async (input) => {
        const existing = sessions.get(input.sessionID);
        if (!existing) {
          throw new Error(`SessionNotFoundError: ${input.sessionID}`);
        }
        return existing;
      },
      remove: async (input) => {
        sessions.delete(input.sessionID);
      },
      switchAgent: async () => undefined,
      switchModel: async () => undefined,
      prompt: async (input) => {
        if (!sessions.has(input.sessionID)) {
          throw new Error(`SessionNotFoundError: ${input.sessionID}`);
        }
        return {
          id: "msg_user_1",
          sessionID: input.sessionID,
          time: { created: Date.now() },
          type: "user",
          payload: { text: input.text },
          delivery: "queue",
        };
      },
      synthetic: async (input) => {
        synthetics.push({
          sessionID: input.sessionID,
          description: input.description,
          text: input.text,
          metadata: input.metadata,
          delivery: input.delivery,
          resume: input.resume,
        });
        return {
          id: "msg_syn_1",
          sessionID: input.sessionID,
          time: { created: Date.now() },
          type: "synthetic",
          payload: { text: input.text },
          delivery: "queue",
        };
      },
      interrupt: async () => ({ interrupted: true }),
      update: async () => undefined,
      context: async () => [],
      form: {
        list: async () => [],
        get: async () => {
          throw new Error("FormNotFoundError");
        },
        reply: async () => undefined,
      },
      instructions: {
        entry: {
          put: async (input) => {
            instructionsPuts.push({ sessionID: input.sessionID, key: input.key, value: input.value });
          },
        },
      },
    },
    permission: {
      list: async () => [],
      reply: async () => undefined,
    },
    agent: {
      transform: async () => ({ dispose: async () => undefined }),
    },
    tool: {
      transform: async (transform) => {
        await transform({
          list: () => [],
          get: () => undefined,
          namespace: () => undefined,
          add: (toolDef) => {
            toolHandlers.set(toolDef.name, (input, context) =>
              Promise.resolve(Reflect.apply(toolDef.execute, undefined, [input, context])));
          },
          update: () => undefined,
          remove: () => undefined,
        });
        return { dispose: async () => undefined };
      },
      hook: async () => ({ dispose: async () => undefined }),
    },
    rpc: {
      register: rpcRegister,
    },
    event: {
      subscribe: subscribeEvents,
    },
  };

  const callRpc = async (method: string, input: unknown): Promise<unknown> => {
    const handler = handlers[method];
    assert.ok(handler, `RPC handler "${method}" must be registered`);
    const controller = new AbortController();
    return handler(input, {
      signal: controller.signal,
      error: (type, message, data) => ({ __rpcError: true, type, message, data }),
    });
  };

  const closeEvents = () => {
    closed = true;
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = undefined;
      resolve();
    }
  };

  return {
    ctx,
    sessions,
    instructionsPuts,
    synthetics,
    rpcEvents,
    toolHandlers,
    callRpc,
    closeEvents,
  };
}

test("1. parseGhPrViewOutput interpreta OPEN con checks passing/failing/pending/unknown, MERGED/CLOSED, merge queue e inválidos", () => {
  const openPassing = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      mergeStateStatus: "CLEAN",
      reviewDecision: "APPROVED",
      title: "Add PR watcher",
      statusCheckRollup: [
        { conclusion: "SUCCESS", status: "COMPLETED" },
        { conclusion: "NEUTRAL", status: "COMPLETED" },
        { conclusion: "SKIPPED", status: "COMPLETED" },
      ],
    }),
    1234,
  );
  assert.ok(openPassing);
  assert.equal(openPassing.state, "OPEN");
  assert.equal(openPassing.checkStatus, "passing");
  assert.equal(openPassing.reviewDecision, "APPROVED");
  assert.equal(openPassing.mergeQueue, false);
  assert.equal(openPassing.title, "Add PR watcher");
  assert.equal(openPassing.checkedAt, 1234);

  const openPassingWrapped = parseGhPrViewOutput(
    JSON.stringify({
      state: "open",
      statusCheckRollup: { contexts: [{ state: "SUCCESS" }] },
    }),
  );
  assert.ok(openPassingWrapped);
  assert.equal(openPassingWrapped.state, "OPEN");
  assert.equal(openPassingWrapped.checkStatus, "passing");
  assert.equal(openPassingWrapped.reviewDecision, undefined);
  assert.equal(openPassingWrapped.title, undefined);

  const failingByConclusion = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: [
        { conclusion: "SUCCESS", status: "COMPLETED" },
        { conclusion: "FAILURE", status: "COMPLETED" },
        { conclusion: "PENDING", status: "IN_PROGRESS" },
      ],
    }),
  );
  assert.ok(failingByConclusion);
  assert.equal(failingByConclusion.checkStatus, "failing");

  const failingByState = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: { nodes: [{ state: "FAILURE" }] },
    }),
  );
  assert.ok(failingByState);
  assert.equal(failingByState.checkStatus, "failing");

  const pendingByStatus = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: [{ status: "IN_PROGRESS" }, { conclusion: "SUCCESS" }],
    }),
  );
  assert.ok(pendingByStatus);
  assert.equal(pendingByStatus.checkStatus, "pending");

  const pendingByState = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: [{ state: "PENDING" }],
    }),
  );
  assert.ok(pendingByState);
  assert.equal(pendingByState.checkStatus, "pending");

  const pendingByConclusion = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: [{ status: "COMPLETED", conclusion: "PENDING" }],
    }),
  );
  assert.ok(pendingByConclusion);
  assert.equal(pendingByConclusion.checkStatus, "pending");

  const emptyRollup = parseGhPrViewOutput(
    JSON.stringify({ state: "OPEN", statusCheckRollup: [] }),
  );
  assert.ok(emptyRollup);
  assert.equal(emptyRollup.checkStatus, "unknown");

  const missingRollup = parseGhPrViewOutput(JSON.stringify({ state: "OPEN" }));
  assert.ok(missingRollup);
  assert.equal(missingRollup.checkStatus, "unknown");

  const unknownConclusion = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: [{ status: "COMPLETED", conclusion: "SOMETHING_ELSE" }],
    }),
  );
  assert.ok(unknownConclusion);
  assert.equal(unknownConclusion.checkStatus, "unknown");

  const merged = parseGhPrViewOutput(
    JSON.stringify({
      state: "MERGED",
      statusCheckRollup: [{ conclusion: "SUCCESS" }],
    }),
    55,
  );
  assert.ok(merged);
  assert.equal(merged.state, "MERGED");
  assert.equal(merged.checkStatus, "passing");
  assert.equal(merged.checkedAt, 55);

  const closed = parseGhPrViewOutput(JSON.stringify({ state: "CLOSED" }), 66);
  assert.ok(closed);
  assert.equal(closed.state, "CLOSED");
  assert.equal(closed.checkStatus, "unknown");
  assert.equal(closed.checkedAt, 66);

  const autoMergeObject = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      autoMergeRequest: { enabledAt: "2026-01-01T00:00:00Z" },
      statusCheckRollup: [{ conclusion: "SUCCESS" }],
    }),
  );
  assert.ok(autoMergeObject);
  assert.equal(autoMergeObject.mergeQueue, true);

  const autoMergeTrue = parseGhPrViewOutput(
    JSON.stringify({ state: "OPEN", autoMergeRequest: true }),
  );
  assert.ok(autoMergeTrue);
  assert.equal(autoMergeTrue.mergeQueue, true);

  const mergeQueueFlag = parseGhPrViewOutput(
    JSON.stringify({ state: "OPEN", mergeQueue: true }),
  );
  assert.ok(mergeQueueFlag);
  assert.equal(mergeQueueFlag.mergeQueue, true);

  const queuedMergeState = parseGhPrViewOutput(
    JSON.stringify({ state: "OPEN", mergeStateStatus: "QUEUED" }),
  );
  assert.ok(queuedMergeState);
  assert.equal(queuedMergeState.mergeQueue, true);

  const mergeQueueState = parseGhPrViewOutput(
    JSON.stringify({ state: "OPEN", mergeStateStatus: "MERGE_QUEUE" }),
  );
  assert.ok(mergeQueueState);
  assert.equal(mergeQueueState.mergeQueue, true);

  const inQueueState = parseGhPrViewOutput(
    JSON.stringify({ state: "OPEN", mergeStateStatus: "IN_QUEUE" }),
  );
  assert.ok(inQueueState);
  assert.equal(inQueueState.mergeQueue, true);

  const notQueued = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      mergeStateStatus: "CLEAN",
      mergeQueue: false,
      autoMergeRequest: null,
    }),
  );
  assert.ok(notQueued);
  assert.equal(notQueued.mergeQueue, false);

  assert.equal(parseGhPrViewOutput("not valid json"), undefined);
  assert.equal(parseGhPrViewOutput(""), undefined);
  assert.equal(parseGhPrViewOutput("[]"), undefined);
  assert.equal(parseGhPrViewOutput('"OPEN"'), undefined);
  assert.equal(parseGhPrViewOutput("123"), undefined);
  assert.equal(parseGhPrViewOutput("null"), undefined);
  assert.equal(parseGhPrViewOutput(JSON.stringify({})), undefined);
  assert.equal(parseGhPrViewOutput(JSON.stringify({ state: "DRAFT" })), undefined);
  assert.equal(parseGhPrViewOutput(JSON.stringify({ state: 123 })), undefined);
});

test("2. deriveThreadTransitionFromPr cubre MERGED, CLOSED, OPEN failing, merge queue, passing y working", () => {
  const merged = deriveThreadTransitionFromPr(
    "working",
    makePrInfo({ state: "MERGED" }),
    42,
  );
  assert.equal(merged.nextStatus, "resolved");
  assert.equal(merged.subtitle, "PR fusionada");
  assert.equal(merged.notifyHeadline, "PR #42 fusionada");

  const mergedWithoutNumber = deriveThreadTransitionFromPr(
    "landing",
    makePrInfo({ state: "MERGED" }),
  );
  assert.equal(mergedWithoutNumber.nextStatus, "resolved");
  assert.equal(mergedWithoutNumber.notifyHeadline, "PR fusionada");

  const closed = deriveThreadTransitionFromPr(
    "working",
    makePrInfo({ state: "CLOSED" }),
    42,
  );
  assert.equal(closed.nextStatus, "idle");
  assert.equal(closed.subtitle, "PR cerrada");
  assert.equal(closed.notifyHeadline, undefined);

  const failing = deriveThreadTransitionFromPr(
    "landing",
    makePrInfo({ state: "OPEN", checkStatus: "failing" }),
    42,
  );
  assert.equal(failing.nextStatus, "waiting_on_you");
  assert.equal(failing.subtitle, "CI fallando");
  assert.equal(failing.waitingReason, "CI fallando en PR #42");
  assert.equal(failing.notifyHeadline, "CI fallando en PR #42");

  const failingQueued = deriveThreadTransitionFromPr(
    "landing",
    makePrInfo({ state: "OPEN", checkStatus: "failing", mergeQueue: true }),
    42,
  );
  assert.equal(failingQueued.nextStatus, "waiting_on_you");
  assert.equal(failingQueued.notifyHeadline, "CI fallando en PR #42");

  const inMergeQueue = deriveThreadTransitionFromPr(
    "working",
    makePrInfo({ state: "OPEN", checkStatus: "passing", mergeQueue: true }),
    7,
  );
  assert.equal(inMergeQueue.nextStatus, "landing");
  assert.equal(inMergeQueue.subtitle, "PR en cola de merge");
  assert.equal(inMergeQueue.notifyHeadline, undefined);

  const passingIdle = deriveThreadTransitionFromPr(
    "idle",
    makePrInfo({ state: "OPEN", checkStatus: "passing" }),
    7,
  );
  assert.equal(passingIdle.nextStatus, "ready_for_review");
  assert.equal(passingIdle.subtitle, "PR lista para revisar (CI verde)");

  const passingWorking = deriveThreadTransitionFromPr(
    "working",
    makePrInfo({ state: "OPEN", checkStatus: "passing" }),
    7,
  );
  assert.equal(passingWorking.nextStatus, undefined);
  assert.equal(passingWorking.subtitle, undefined);

  const pendingIdle = deriveThreadTransitionFromPr(
    "idle",
    makePrInfo({ state: "OPEN", checkStatus: "pending" }),
    7,
  );
  assert.equal(pendingIdle.nextStatus, undefined);
  assert.equal(pendingIdle.subtitle, undefined);
});

test("3. moveSessionToProject crea el hilo con el título de la sesión, evita duplicados y devuelve not_found sin proyecto", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-v05-move-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(
      makeProject({
        id: "proj_move",
        name: "Move Target",
        coordinatorSessionID: "ses_coord_move",
      }),
    );

    const harness = createV05MockHarness("C:\\Repos\\Alpha");
    harness.sessions.set(
      "ses_external",
      makeSessionInfo("ses_external", "C:\\Repos\\External", { title: "Sesión externa" }),
    );

    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const created = await harness.callRpc("moveSessionToProject", {
        projectID: "proj_move",
        sessionID: "ses_external",
      });
      const createdThread = Reflect.get(Object(created), "thread");
      assert.ok(typeof createdThread === "object" && createdThread !== null);
      const createdThreadID = String(Reflect.get(createdThread, "id"));
      assert.equal(Reflect.get(createdThread, "title"), "Sesión externa");
      assert.equal(Reflect.get(createdThread, "goal"), "Sesión externa");
      assert.equal(Reflect.get(createdThread, "sessionID"), "ses_external");
      assert.equal(Reflect.get(createdThread, "projectID"), "proj_move");
      assert.equal(Reflect.get(createdThread, "status"), "idle");
      assert.equal(Reflect.get(createdThread, "subtitle"), "Sesión movida al proyecto");
      assert.equal(Reflect.get(createdThread, "directory"), "C:\\Repos\\External");

      const saved = await store.getThread(createdThreadID);
      assert.ok(saved);
      assert.equal(saved.title, "Sesión externa");
      assert.equal(saved.sessionID, "ses_external");
      assert.equal((await store.listThreads("proj_move")).length, 1);
      assert.equal(
        harness.rpcEvents.some(
          (evt) =>
            evt.name === "updated" &&
            Reflect.get(Object(evt.payload), "projectID") === "proj_move" &&
            Reflect.get(Object(evt.payload), "threadID") === createdThreadID &&
            Reflect.get(Object(evt.payload), "reason") === "thread_moved_in",
        ),
        true,
      );

      const duplicate = await harness.callRpc("moveSessionToProject", {
        projectID: "proj_move",
        sessionID: "ses_external",
      });
      const duplicateThread = Reflect.get(Object(duplicate), "thread");
      assert.ok(typeof duplicateThread === "object" && duplicateThread !== null);
      assert.equal(Reflect.get(duplicateThread, "id"), createdThreadID);
      assert.equal((await store.listThreads("proj_move")).length, 1);

      const missingProject = await harness.callRpc("moveSessionToProject", {
        projectID: "proj_missing",
        sessionID: "ses_external",
      });
      assert.equal(Reflect.get(Object(missingProject), "type"), "not_found");

      const missingSession = await harness.callRpc("moveSessionToProject", {
        projectID: "proj_move",
        sessionID: "ses_missing",
      });
      assert.equal(Reflect.get(Object(missingSession), "type"), "not_found");
      assert.equal((await store.listThreads("proj_move")).length, 1);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("4. refreshPrStatus devuelve updated 0 y threads vacío sin hilos con PR, y not_found si el proyecto no existe", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-v05-pr-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(
      makeProject({
        id: "proj_pr",
        name: "PR Status",
        coordinatorSessionID: "ses_coord_pr",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_no_pr",
        projectID: "proj_pr",
        sessionID: "ses_worker_no_pr",
        title: "Sin PR",
        status: "idle",
      }),
    );

    const harness = createV05MockHarness("C:\\Repos\\Alpha");
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const result = await harness.callRpc("refreshPrStatus", { projectID: "proj_pr" });
      assert.deepEqual(result, { updated: 0, threads: [] });

      const missingProject = await harness.callRpc("refreshPrStatus", {
        projectID: "proj_missing",
      });
      assert.equal(Reflect.get(Object(missingProject), "type"), "not_found");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
