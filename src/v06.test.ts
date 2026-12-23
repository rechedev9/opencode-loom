import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import { buildProjectHandoffMarkdown } from "./handoff.ts";
import { setupProjectsPlugin, type ProjectsPluginContext } from "./index.ts";
import {
  areDependenciesSatisfied,
  findFileCollision,
  isSnoozeExpired,
  pickRunnableQueuedThreads,
} from "./queue.ts";
import { ProjectsRpc } from "./rpc.ts";
import { ProjectStore } from "./store.ts";
import type {
  ArtifactRecord,
  ContextItem,
  MemoryEntry,
  ProjectRecord,
  ThreadPrInfo,
  ThreadRecord,
  ThreadStatus,
} from "./types.ts";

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

function readProp(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

function readArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function makeSessionInfo(
  id: string,
  directory: string,
  model?: { providerID: string; id: string; variant?: string },
): SessionInfo {
  return {
    id,
    projectID: "proj_sys",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1000, updated: 1000 },
    location: { directory },
    ...(model ? { model } : {}),
  };
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "proj_1",
    name: "Alpha",
    goal: "Construir v0.6",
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
    goal: "Implementar cola v0.6",
    status: "working",
    subtitle: "Editando src/queue.ts",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makePrInfo(overrides: Partial<ThreadPrInfo> = {}): ThreadPrInfo {
  return {
    state: "OPEN",
    checkStatus: "passing",
    mergeQueue: false,
    checkedAt: 1000,
    ...overrides,
  };
}

function createV06MockHarness(directory: string) {
  const sessions = new Map<string, SessionInfo>();
  const prompts: Array<{ sessionID: string; text: string }> = [];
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

  let nextSessionSeq = 1;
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
      create: async (input) => {
        const targetDir = input?.location?.directory ?? directory;
        const id = `ses_created_${nextSessionSeq}`;
        nextSessionSeq += 1;
        const model = input?.model ?? undefined;
        const info = makeSessionInfo(id, targetDir, model);
        sessions.set(id, info);
        return info;
      },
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
        prompts.push({ sessionID: input.sessionID, text: input.text });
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
          put: async () => undefined,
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
    prompts,
    synthetics,
    rpcEvents,
    toolHandlers,
    callRpc,
    closeEvents,
  };
}

async function withTempStore(
  prefix: string,
  run: (store: ProjectStore, dir: string) => Promise<void>,
): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await run(store, dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("1. queue.ts: areDependenciesSatisfied, pickRunnableQueuedThreads, findFileCollision e isSnoozeExpired", () => {
  const main = makeThread({ id: "thr_main", dependsOn: ["thr_dep"] });
  const depWithStatus = (status: ThreadStatus): ThreadRecord =>
    makeThread({ id: "thr_dep", status });

  assert.equal(areDependenciesSatisfied(makeThread({ id: "thr_free" }), []), true);
  assert.equal(
    areDependenciesSatisfied(makeThread({ id: "thr_free", dependsOn: [] }), []),
    true,
  );
  assert.equal(areDependenciesSatisfied(main, [depWithStatus("idle")]), true);
  assert.equal(areDependenciesSatisfied(main, [depWithStatus("ready_for_review")]), true);
  assert.equal(areDependenciesSatisfied(main, [depWithStatus("resolved")]), true);
  assert.equal(areDependenciesSatisfied(main, [depWithStatus("working")]), false);
  assert.equal(areDependenciesSatisfied(main, [depWithStatus("landing")]), false);
  assert.equal(areDependenciesSatisfied(main, [depWithStatus("queued")]), false);
  assert.equal(areDependenciesSatisfied(main, [depWithStatus("snoozed")]), false);
  assert.equal(areDependenciesSatisfied(main, [depWithStatus("waiting_on_you")]), false);
  assert.equal(areDependenciesSatisfied(main, []), true);
  assert.equal(
    areDependenciesSatisfied(makeThread({ id: "thr_main", dependsOn: ["thr_missing"] }), [main]),
    true,
  );
  assert.equal(
    areDependenciesSatisfied(makeThread({ id: "thr_main", dependsOn: ["thr_main"] }), [main]),
    true,
  );

  const fifoProject = makeProject({ id: "proj_fifo", maxConcurrentThreads: 2 });
  const workingThread = makeThread({ id: "thr_work", status: "working", createdAt: 100 });
  const blockedEarly = makeThread({
    id: "thr_blocked_early",
    status: "queued",
    createdAt: 50,
    dependsOn: ["thr_work"],
  });
  const lateQueued = makeThread({ id: "thr_late", status: "queued", createdAt: 300 });
  const earlyQueued = makeThread({ id: "thr_early", status: "queued", createdAt: 150 });
  const midQueued = makeThread({ id: "thr_mid", status: "queued", createdAt: 200 });

  const withWorking = pickRunnableQueuedThreads(fifoProject, [
    lateQueued,
    blockedEarly,
    workingThread,
    midQueued,
    earlyQueued,
  ]);
  assert.deepEqual(
    withWorking.map((item) => item.id),
    ["thr_early"],
  );

  const withoutWorking = pickRunnableQueuedThreads(fifoProject, [
    lateQueued,
    earlyQueued,
    midQueued,
  ]);
  assert.deepEqual(
    withoutWorking.map((item) => item.id),
    ["thr_early", "thr_mid"],
  );

  const depResolved = makeThread({ id: "thr_done", status: "resolved", createdAt: 10 });
  const blockedNowReady = makeThread({
    id: "thr_now_ready",
    status: "queued",
    createdAt: 20,
    dependsOn: ["thr_done"],
  });
  const depPicked = pickRunnableQueuedThreads(
    makeProject({ maxConcurrentThreads: 1 }),
    [depResolved, blockedNowReady, earlyQueued],
  );
  assert.deepEqual(
    depPicked.map((item) => item.id),
    ["thr_now_ready"],
  );

  const noSlots = pickRunnableQueuedThreads(
    makeProject({ maxConcurrentThreads: 2 }),
    [
      makeThread({ id: "thr_w1", status: "working" }),
      makeThread({ id: "thr_w2", status: "working" }),
      earlyQueued,
    ],
  );
  assert.deepEqual(noSlots, []);

  const unlimited = pickRunnableQueuedThreads(
    makeProject({ maxConcurrentThreads: undefined }),
    [lateQueued, earlyQueued, midQueued, workingThread],
  );
  assert.deepEqual(
    unlimited.map((item) => item.id),
    ["thr_early", "thr_mid", "thr_late"],
  );

  const target = makeThread({
    id: "thr_target",
    status: "working",
    directory: "C:\\Repos\\Alpha",
  });
  const siblingSameDir = makeThread({
    id: "thr_sibling",
    status: "working",
    directory: "C:\\Repos\\Alpha",
    touchedFiles: ["C:\\Repos\\Alpha\\src\\index.ts"],
  });
  const collision = findFileCollision(target, "c:/repos/alpha/src/index.ts", [siblingSameDir]);
  assert.ok(collision);
  assert.equal(collision.id, "thr_sibling");

  assert.equal(
    findFileCollision(target, "C:\\Repos\\Alpha\\src\\index.ts", [target]),
    undefined,
  );

  const siblingOtherWorktree = makeThread({
    id: "thr_worktree",
    status: "working",
    directory: "C:\\Repos\\Alpha",
    worktreeDirectory: "C:\\Repos\\Alpha-wt1",
    touchedFiles: ["C:\\Repos\\Alpha\\src\\index.ts"],
  });
  assert.equal(
    findFileCollision(target, "C:\\Repos\\Alpha\\src\\index.ts", [siblingOtherWorktree]),
    undefined,
  );

  const targetInWorktree = makeThread({
    id: "thr_target_wt",
    status: "working",
    directory: "C:\\Repos\\Alpha",
    worktreeDirectory: "C:\\Repos\\Alpha-wt1",
  });
  const siblingSameWorktree = makeThread({
    id: "thr_sibling_wt",
    status: "working",
    directory: "C:\\Repos\\Alpha",
    worktreeDirectory: "C:\\Repos\\Alpha-wt1",
    touchedFiles: ["C:\\Repos\\Alpha-wt1\\src\\app.ts"],
  });
  const worktreeCollision = findFileCollision(
    targetInWorktree,
    "C:\\Repos\\Alpha-wt1\\src\\app.ts",
    [siblingSameWorktree],
  );
  assert.ok(worktreeCollision);
  assert.equal(worktreeCollision.id, "thr_sibling_wt");

  const siblingOtherWorktreeSameFile = makeThread({
    id: "thr_wt2",
    status: "working",
    directory: "C:\\Repos\\Alpha",
    worktreeDirectory: "C:\\Repos\\Alpha-wt2",
    touchedFiles: ["C:\\Repos\\Alpha-wt1\\src\\app.ts"],
  });
  assert.equal(
    findFileCollision(targetInWorktree, "C:\\Repos\\Alpha-wt1\\src\\app.ts", [
      siblingOtherWorktreeSameFile,
    ]),
    undefined,
  );

  assert.equal(
    findFileCollision(target, "C:\\Repos\\Alpha\\src\\index.ts", [
      makeThread({
        id: "thr_idle",
        status: "idle",
        directory: "C:\\Repos\\Alpha",
        touchedFiles: ["C:\\Repos\\Alpha\\src\\index.ts"],
      }),
    ]),
    undefined,
  );
  assert.equal(
    findFileCollision(target, "C:\\Repos\\Alpha\\src\\index.ts", [
      makeThread({
        id: "thr_queued",
        status: "queued",
        directory: "C:\\Repos\\Alpha",
        touchedFiles: ["C:\\Repos\\Alpha\\src\\index.ts"],
      }),
    ]),
    undefined,
  );
  assert.equal(
    findFileCollision(target, "C:\\Repos\\Alpha\\src\\index.ts", [
      makeThread({
        id: "thr_other_file",
        status: "working",
        directory: "C:\\Repos\\Alpha",
        touchedFiles: ["C:\\Repos\\Alpha\\src\\queue.ts"],
      }),
    ]),
    undefined,
  );
  assert.equal(
    findFileCollision(target, "C:\\Repos\\Alpha\\src\\index.ts", [
      makeThread({
        id: "thr_no_touched",
        status: "working",
        directory: "C:\\Repos\\Alpha",
      }),
    ]),
    undefined,
  );
  assert.equal(
    findFileCollision(target, "", [siblingSameDir]),
    undefined,
  );

  assert.equal(isSnoozeExpired({ status: "snoozed", snoozedUntil: 1000 }, 1000), true);
  assert.equal(isSnoozeExpired({ status: "snoozed", snoozedUntil: 999 }, 1000), true);
  assert.equal(isSnoozeExpired({ status: "snoozed", snoozedUntil: 1001 }, 1000), false);
  assert.equal(isSnoozeExpired({ status: "idle", snoozedUntil: 999 }, 1000), false);
  assert.equal(isSnoozeExpired({ status: "snoozed" }, 1000), false);
  assert.equal(
    isSnoozeExpired({ status: "snoozed", snoozedUntil: Number.NaN }, 1000),
    false,
  );
});

test("2. handoff.ts: buildProjectHandoffMarkdown incluye todas las secciones y datos de hilos", () => {
  const memory: readonly MemoryEntry[] = [
    { key: "queue-policy", content: "FIFO con dependsOn", updatedAt: 1500 },
  ];
  const contextItems: readonly ContextItem[] = [
    {
      id: "ctx_repo",
      kind: "repo",
      label: "opencode-projects",
      target: "C:\\Repos\\Alpha",
      addedAt: 1000,
    },
    {
      id: "ctx_url",
      kind: "url",
      label: "Docs v0.6",
      target: "https://example.com/docs",
      addedAt: 1000,
    },
  ];
  const artifacts: readonly ArtifactRecord[] = [
    {
      id: "art_plan",
      title: "Plan v0.6",
      path: "docs/plan-v06.md",
      summary: "Plan detallado de la cola",
      createdAt: 1000,
      updatedAt: 1000,
    },
  ];
  const project = makeProject({
    id: "proj_handoff",
    name: "Alpha Handoff",
    goal: "Entregar v0.6 con cola y handoff",
    directory: "C:\\Repos\\Alpha",
    instructions: "Ejecuta pnpm run check antes de terminar.",
    memory,
    contextItems,
    artifacts,
  });

  const snoozedUntil = Date.UTC(2026, 0, 2, 3, 4, 5);
  const threads: readonly ThreadRecord[] = [
    makeThread({
      id: "thr_wait",
      title: "Esperando revisión",
      status: "waiting_on_you",
      subtitle: "Bloqueado",
      waitingReason: "Falta aprobar plan",
    }),
    makeThread({
      id: "thr_review",
      title: "PR lista",
      status: "ready_for_review",
      subtitle: "Listo para merge",
      branch: "feat/v06",
      worktreeDirectory: "C:\\wt\\pr",
      prUrl: "https://github.com/rechedev9/opencode-loom/pull/42",
      prInfo: makePrInfo({ state: "OPEN", checkStatus: "passing" }),
    }),
    makeThread({
      id: "thr_work",
      title: "Implementando cola",
      status: "working",
      subtitle: "Editando src/queue.ts",
      dependsOn: ["thr_wait"],
      lastReportedSummary: "Cola lista",
    }),
    makeThread({
      id: "thr_queue",
      title: "En cola",
      status: "queued",
      subtitle: "En cola...",
    }),
    makeThread({
      id: "thr_snooze",
      title: "Pospuesto",
      status: "snoozed",
      subtitle: "Pospuesto: Revisar luego",
      snoozeNote: "Revisar luego",
      snoozedUntil,
    }),
    makeThread({
      id: "thr_idle",
      title: "Inactivo",
      status: "idle",
      subtitle: "Terminado",
    }),
  ];

  const generatedAt = Date.UTC(2026, 0, 1, 10, 0, 0);
  const markdown = buildProjectHandoffMarkdown(project, threads, generatedAt);

  assert.match(markdown, /^# HANDOFF: Alpha Handoff\n/);
  assert.ok(markdown.includes("- **Project ID:** `proj_handoff`"));
  assert.ok(markdown.includes("- **Directorio:** `C:\\Repos\\Alpha`"));
  assert.ok(markdown.includes("- **Generado:** 2026-01-01T10:00:00.000Z"));
  assert.ok(markdown.includes("## Objetivo\nEntregar v0.6 con cola y handoff"));
  assert.ok(
    markdown.includes("## Instrucciones\nEjecuta pnpm run check antes de terminar."),
  );
  assert.ok(markdown.includes("## Memoria compartida"));
  assert.ok(markdown.includes("- **queue-policy**: FIFO con dependsOn"));
  assert.ok(markdown.includes("## Hilos"));
  assert.ok(markdown.includes("### Bloqueados / Esperando respuesta (1)"));
  assert.ok(markdown.includes("### En revisión (PR) (1)"));
  assert.ok(markdown.includes("### Activos (1)"));
  assert.ok(markdown.includes("### En cola / Pospuestos (2)"));
  assert.ok(markdown.includes("### Inactivos / Resueltos (1)"));
  assert.ok(markdown.includes("**[waiting_on_you] Esperando revisión** (`thr_wait`)"));
  assert.ok(markdown.includes("Motivo: Falta aprobar plan"));
  assert.ok(markdown.includes("Resumen: Cola lista"));
  assert.ok(markdown.includes("Rama: `feat/v06`"));
  assert.ok(markdown.includes("Worktree: `C:\\wt\\pr`"));
  assert.ok(
    markdown.includes(
      "PR: https://github.com/rechedev9/opencode-loom/pull/42 (OPEN, CI: passing)",
    ),
  );
  assert.ok(markdown.includes("Depende de: thr_wait"));
  assert.ok(markdown.includes("Recordatorio: Revisar luego"));
  assert.ok(markdown.includes("Despierta: 2026-01-02T03:04:05.000Z"));
  assert.ok(markdown.includes("## Contexto vinculado"));
  assert.ok(markdown.includes("- [repo] **opencode-projects**: `C:\\Repos\\Alpha`"));
  assert.ok(
    markdown.includes("- [url] **Docs v0.6**: `https://example.com/docs`"),
  );
  assert.ok(markdown.includes("## Artefactos"));
  assert.ok(
    markdown.includes("- **Plan v0.6** (`docs/plan-v06.md`): Plan detallado de la cola"),
  );
  assert.ok(markdown.endsWith("\n"));
  assert.equal(markdown.endsWith("\n\n"), false);

  const waitingIndex = markdown.indexOf("### Bloqueados / Esperando respuesta");
  const reviewIndex = markdown.indexOf("### En revisión (PR)");
  const activeIndex = markdown.indexOf("### Activos");
  const queuedIndex = markdown.indexOf("### En cola / Pospuestos");
  const restIndex = markdown.indexOf("### Inactivos / Resueltos");
  assert.ok(waitingIndex < reviewIndex);
  assert.ok(reviewIndex < activeIndex);
  assert.ok(activeIndex < queuedIndex);
  assert.ok(queuedIndex < restIndex);

  const emptyProject = makeProject({
    id: "proj_empty",
    name: "Vacío",
    goal: "   ",
    instructions: "   ",
    memory: [],
    contextItems: [],
    artifacts: [],
  });
  const emptyMarkdown = buildProjectHandoffMarkdown(emptyProject, [], generatedAt);
  assert.ok(emptyMarkdown.includes("_Sin objetivo definido._"));
  assert.equal(emptyMarkdown.includes("## Instrucciones"), false);
  assert.ok(emptyMarkdown.includes("_Sin entradas de memoria._"));
  assert.ok(emptyMarkdown.includes("_No hay hilos registrados en este proyecto._"));
  assert.ok(emptyMarkdown.includes("_Sin elementos de contexto vinculados._"));
  assert.ok(emptyMarkdown.includes("_Sin artefactos registrados._"));
  assert.equal(emptyMarkdown.includes("### Bloqueados"), false);
});

test("3. RPC spawnThread con maxConcurrentThreads=1 encola el segundo y drainProjectQueue lo arranca al resolver el primero", async () => {
  await withTempStore("opencode-projects-v06-queue-", async (store) => {
    await store.saveProject(
      makeProject({
        id: "proj_queue",
        name: "Cola FIFO",
        directory: "C:\\Repos\\Alpha",
        coordinatorSessionID: "ses_coord_queue",
        maxConcurrentThreads: 1,
      }),
    );

    const harness = createV06MockHarness("C:\\Repos\\Alpha");
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const firstResult = await harness.callRpc("spawnThread", {
        projectID: "proj_queue",
        title: "Primero",
        prompt: "Haz uno",
      });
      const firstThread = readProp(firstResult, "thread");
      const firstID = String(readProp(firstThread, "id"));
      assert.equal(readProp(firstThread, "status"), "working");
      assert.equal(harness.prompts.length, 1);
      assert.equal(harness.prompts[0]?.text, "Haz uno");

      const secondResult = await harness.callRpc("spawnThread", {
        projectID: "proj_queue",
        title: "Segundo",
        prompt: "Haz dos",
      });
      const secondThread = readProp(secondResult, "thread");
      const secondID = String(readProp(secondThread, "id"));
      assert.equal(readProp(secondThread, "status"), "queued");
      assert.equal(readProp(secondThread, "subtitle"), "En cola...");
      assert.equal(readProp(secondThread, "sessionID"), "");
      assert.equal(harness.prompts.length, 1);
      assert.equal(
        harness.prompts.some((entry) => entry.text === "Haz dos"),
        false,
      );

      const queuedStored = await store.getThread(secondID);
      assert.ok(queuedStored);
      assert.equal(queuedStored.status, "queued");
      assert.equal(
        harness.rpcEvents.some(
          (evt) =>
            evt.name === "updated" &&
            readProp(evt.payload, "reason") === "thread_queued" &&
            readProp(evt.payload, "threadID") === secondID,
        ),
        true,
      );

      await harness.callRpc("setThreadStatus", {
        threadID: firstID,
        status: "resolved",
        subtitle: "Hecho",
      });

      const startedStored = await store.getThread(secondID);
      assert.ok(startedStored);
      assert.equal(startedStored.status, "working");
      assert.ok(startedStored.sessionID.length > 0);
      assert.equal(startedStored.subtitle, "Iniciando tarea");
      assert.equal(harness.prompts.length, 2);
      assert.equal(harness.prompts[1]?.text, "Haz dos");
      assert.equal(harness.prompts[1]?.sessionID, startedStored.sessionID);
      assert.equal(
        harness.rpcEvents.some(
          (evt) =>
            evt.name === "updated" &&
            readProp(evt.payload, "reason") === "thread_dequeued" &&
            readProp(evt.payload, "threadID") === secondID,
        ),
        true,
      );

      const missingProject = await harness.callRpc("spawnThread", {
        projectID: "proj_missing",
        title: "Nada",
        prompt: "Nada",
      });
      assert.equal(readProp(missingProject, "type"), "not_found");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("4. RPC spawnThread con dependsOn espera a que el hilo dependido termine", async () => {
  await withTempStore("opencode-projects-v06-deps-", async (store) => {
    await store.saveProject(
      makeProject({
        id: "proj_deps",
        name: "Dependencias",
        directory: "C:\\Repos\\Alpha",
        coordinatorSessionID: "ses_coord_deps",
      }),
    );

    const harness = createV06MockHarness("C:\\Repos\\Alpha");
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const baseResult = await harness.callRpc("spawnThread", {
        projectID: "proj_deps",
        title: "Base",
        prompt: "Prepara la base",
      });
      const baseThread = readProp(baseResult, "thread");
      const baseID = String(readProp(baseThread, "id"));
      assert.equal(readProp(baseThread, "status"), "working");
      assert.equal(harness.prompts.length, 1);

      const dependentResult = await harness.callRpc("spawnThread", {
        projectID: "proj_deps",
        title: "Dependiente",
        prompt: "Trabaja sobre la base",
        dependsOn: [baseID],
      });
      const dependentThread = readProp(dependentResult, "thread");
      const dependentID = String(readProp(dependentThread, "id"));
      assert.equal(readProp(dependentThread, "status"), "queued");
      assert.equal(readProp(dependentThread, "subtitle"), "Esperando dependencias...");
      assert.deepEqual(readProp(dependentThread, "dependsOn"), [baseID]);
      assert.equal(harness.prompts.length, 1);

      const queuedStored = await store.getThread(dependentID);
      assert.ok(queuedStored);
      assert.equal(queuedStored.status, "queued");
      assert.deepEqual(queuedStored.dependsOn, [baseID]);

      await harness.callRpc("setThreadStatus", {
        threadID: baseID,
        status: "resolved",
        subtitle: "Base terminada",
      });

      const startedStored = await store.getThread(dependentID);
      assert.ok(startedStored);
      assert.equal(startedStored.status, "working");
      assert.equal(startedStored.subtitle, "Iniciando tarea");
      assert.deepEqual(startedStored.dependsOn, [baseID]);
      assert.ok(startedStored.sessionID.length > 0);
      assert.equal(harness.prompts.length, 2);
      assert.equal(harness.prompts[1]?.text, "Trabaja sobre la base");
      assert.equal(harness.prompts[1]?.sessionID, startedStored.sessionID);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("5. RPC snoozeThread/unsnoozeThread y getWorkspaceOverview con totales y attentionThreads ordenados", async () => {
  await withTempStore("opencode-projects-v06-overview-", async (store) => {
    const futureSnooze = Date.now() + 60 * 60 * 1000;
    await store.saveProject(
      makeProject({
        id: "proj_a",
        name: "Alpha",
        directory: "C:\\Repos\\Alpha",
        coordinatorSessionID: "ses_coord_a",
        pinned: false,
        maxConcurrentThreads: 1,
        updatedAt: 1000,
      }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_b",
        name: "Beta",
        directory: "C:\\Repos\\Beta",
        coordinatorSessionID: "ses_coord_b",
        pinned: false,
        updatedAt: 2000,
      }),
    );

    const seedThreads: readonly ThreadRecord[] = [
      makeThread({
        id: "thr_a_wait1",
        projectID: "proj_a",
        sessionID: "ses_a_wait1",
        title: "Wait 1",
        status: "waiting_on_you",
        updatedAt: 5000,
      }),
      makeThread({
        id: "thr_a_wait2",
        projectID: "proj_a",
        sessionID: "ses_a_wait2",
        title: "Wait 2",
        status: "waiting_on_you",
        updatedAt: 3000,
      }),
      makeThread({
        id: "thr_a_review",
        projectID: "proj_a",
        sessionID: "ses_a_review",
        title: "Review 1",
        status: "ready_for_review",
        updatedAt: 4000,
      }),
      makeThread({
        id: "thr_a_review2",
        projectID: "proj_a",
        sessionID: "ses_a_review2",
        title: "Review 2",
        status: "ready_for_review",
        updatedAt: 6000,
      }),
      makeThread({
        id: "thr_a_work",
        projectID: "proj_a",
        sessionID: "ses_a_work",
        title: "Working A",
        status: "working",
        updatedAt: 7000,
      }),
      makeThread({
        id: "thr_a_queue",
        projectID: "proj_a",
        sessionID: "ses_a_queue",
        title: "Queued A",
        status: "queued",
        updatedAt: 7000,
      }),
      makeThread({
        id: "thr_a_snooze",
        projectID: "proj_a",
        sessionID: "ses_a_snooze",
        title: "Snoozed A",
        status: "snoozed",
        snoozedUntil: futureSnooze,
        updatedAt: 2500,
      }),
      makeThread({
        id: "thr_a_collision",
        projectID: "proj_a",
        sessionID: "ses_a_collision",
        title: "Collision A",
        status: "idle",
        collisions: [
          {
            filePath: "src/index.ts",
            otherThreadID: "thr_other",
            otherThreadTitle: "Otro hilo",
            detectedAt: 1000,
          },
        ],
        updatedAt: 2000,
      }),
      makeThread({
        id: "thr_b_wait",
        projectID: "proj_b",
        sessionID: "ses_b_wait",
        title: "Wait B",
        status: "waiting_on_you",
        updatedAt: 4500,
      }),
      makeThread({
        id: "thr_b_work",
        projectID: "proj_b",
        sessionID: "ses_b_work",
        title: "Working B",
        status: "working",
        updatedAt: 1000,
      }),
      makeThread({
        id: "thr_snooze_target",
        projectID: "proj_a",
        sessionID: "ses_snooze_target",
        title: "Objetivo snooze",
        status: "waiting_on_you",
        waitingReason: "Algo pendiente",
        subtitle: "Esperando",
        updatedAt: 1500,
      }),
    ];
    for (const thread of seedThreads) {
      await store.saveThread(thread);
    }

    const harness = createV06MockHarness("C:\\Repos\\Alpha");
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const before = Date.now();
      const snoozeResult = await harness.callRpc("snoozeThread", {
        threadID: "thr_snooze_target",
        durationMinutes: 30,
        note: "  Revisar mañana  ",
      });
      const after = Date.now();
      const snoozed = readProp(snoozeResult, "thread");
      const snoozedUntil = Number(readProp(snoozed, "snoozedUntil"));
      assert.equal(readProp(snoozed, "status"), "snoozed");
      assert.equal(readProp(snoozed, "snoozeNote"), "Revisar mañana");
      assert.equal(readProp(snoozed, "subtitle"), "Pospuesto: Revisar mañana");
      assert.equal(readProp(snoozed, "waitingReason"), undefined);
      assert.ok(snoozedUntil >= before + 30 * 60 * 1000);
      assert.ok(snoozedUntil <= after + 30 * 60 * 1000);

      const storedSnoozed = await store.getThread("thr_snooze_target");
      assert.ok(storedSnoozed);
      assert.equal(storedSnoozed.status, "snoozed");
      assert.equal(storedSnoozed.snoozeNote, "Revisar mañana");
      assert.equal(
        harness.rpcEvents.some(
          (evt) =>
            evt.name === "updated" &&
            readProp(evt.payload, "reason") === "thread_snoozed" &&
            readProp(evt.payload, "threadID") === "thr_snooze_target",
        ),
        true,
      );

      const unsnoozeResult = await harness.callRpc("unsnoozeThread", {
        threadID: "thr_snooze_target",
      });
      const unsnoozed = readProp(unsnoozeResult, "thread");
      assert.equal(readProp(unsnoozed, "status"), "idle");
      assert.equal(readProp(unsnoozed, "subtitle"), "Recordatorio cancelado");
      assert.equal(readProp(unsnoozed, "snoozedUntil"), undefined);
      assert.equal(readProp(unsnoozed, "snoozeNote"), undefined);
      const storedUnsnoozed = await store.getThread("thr_snooze_target");
      assert.ok(storedUnsnoozed);
      assert.equal(storedUnsnoozed.status, "idle");
      assert.equal(storedUnsnoozed.snoozedUntil, undefined);
      assert.equal(
        harness.rpcEvents.some(
          (evt) =>
            evt.name === "updated" &&
            readProp(evt.payload, "reason") === "thread_unsnoozed" &&
            readProp(evt.payload, "threadID") === "thr_snooze_target",
        ),
        true,
      );

      const invalidDuration = await harness.callRpc("snoozeThread", {
        threadID: "thr_snooze_target",
        durationMinutes: 0,
      });
      assert.equal(readProp(invalidDuration, "type"), "invalid_input");
      assert.equal(
        readProp(readProp(invalidDuration, "data"), "reason"),
        "invalid_duration",
      );

      const negativeDuration = await harness.callRpc("snoozeThread", {
        threadID: "thr_snooze_target",
        durationMinutes: -5,
      });
      assert.equal(readProp(negativeDuration, "type"), "invalid_input");

      const missingSnooze = await harness.callRpc("snoozeThread", {
        threadID: "thr_missing",
        durationMinutes: 10,
      });
      assert.equal(readProp(missingSnooze, "type"), "not_found");

      const missingUnsnooze = await harness.callRpc("unsnoozeThread", {
        threadID: "thr_missing",
      });
      assert.equal(readProp(missingUnsnooze, "type"), "not_found");

      const overview = await harness.callRpc("getWorkspaceOverview", {});
      assert.equal(readProp(overview, "totalProjects"), 2);
      assert.equal(readProp(overview, "totalWorking"), 2);
      assert.equal(readProp(overview, "totalWaiting"), 3);
      assert.equal(readProp(overview, "totalReview"), 2);
      assert.equal(readProp(overview, "totalQueued"), 1);
      assert.equal(readProp(overview, "totalSnoozed"), 1);

      const projects = readArray(readProp(overview, "projects"));
      assert.equal(projects.length, 2);
      const alphaSummary = projects.find((item) => readProp(item, "id") === "proj_a");
      const betaSummary = projects.find((item) => readProp(item, "id") === "proj_b");
      assert.ok(alphaSummary);
      assert.ok(betaSummary);
      assert.equal(readProp(alphaSummary, "waitingCount"), 2);
      assert.equal(readProp(alphaSummary, "workingCount"), 1);
      assert.equal(readProp(alphaSummary, "reviewCount"), 2);
      assert.equal(readProp(alphaSummary, "totalThreads"), 9);
      assert.equal(readProp(betaSummary, "waitingCount"), 1);
      assert.equal(readProp(betaSummary, "workingCount"), 1);
      assert.equal(readProp(betaSummary, "reviewCount"), 0);
      assert.equal(readProp(betaSummary, "totalThreads"), 2);

      const attention = readArray(readProp(overview, "attentionThreads"));
      const attentionIDs = attention.map((item) =>
        readProp(readProp(item, "thread"), "id"),
      );
      assert.deepEqual(attentionIDs, [
        "thr_a_wait1",
        "thr_b_wait",
        "thr_a_wait2",
        "thr_a_review2",
        "thr_a_review",
        "thr_a_collision",
      ]);
      const betaAttention = attention.find(
        (item) => readProp(readProp(item, "thread"), "id") === "thr_b_wait",
      );
      assert.ok(betaAttention);
      assert.equal(readProp(betaAttention, "projectID"), "proj_b");
      assert.equal(readProp(betaAttention, "projectName"), "Beta");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("6. RPC readArtifactContent (existente, truncado >64KiB, missing) y exportProjectHandoff", async () => {
  await withTempStore("opencode-projects-v06-artifacts-", async (store, dir) => {
    const workDir = path.join(dir, "workspace");
    await fs.mkdir(path.join(workDir, "notes"), { recursive: true });
    const planContent = "Contenido del plan\nSegunda línea\n";
    await fs.writeFile(path.join(workDir, "notes", "plan.md"), planContent, "utf8");
    const bigContent = "x".repeat(70000);
    await fs.writeFile(path.join(workDir, "big.txt"), bigContent, "utf8");
    const exactContent = "y".repeat(65536);
    await fs.writeFile(path.join(workDir, "exact.txt"), exactContent, "utf8");

    const artifacts: readonly ArtifactRecord[] = [
      {
        id: "art_plan",
        title: "Plan",
        path: "notes/plan.md",
        summary: "Plan del proyecto",
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: "art_big",
        title: "Grande",
        path: "big.txt",
        summary: "Más de 64KiB",
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: "art_exact",
        title: "Exacto",
        path: "exact.txt",
        summary: "Exactamente 64KiB",
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: "art_missing",
        title: "Ausente",
        path: "no-existe.md",
        summary: "No existe en disco",
        createdAt: 1000,
        updatedAt: 1000,
      },
    ];
    await store.saveProject(
      makeProject({
        id: "proj_art",
        name: "Alpha Export",
        directory: workDir,
        coordinatorSessionID: "ses_coord_art",
        goal: "Exportar handoff",
        instructions: "Mantén los artefactos",
        memory: [{ key: "handoff", content: "Incluye artefactos", updatedAt: 1200 }],
        contextItems: [
          {
            id: "ctx_1",
            kind: "file",
            label: "Plan",
            target: "docs/plan.md",
            addedAt: 1000,
          },
        ],
        artifacts,
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_art",
        projectID: "proj_art",
        sessionID: "ses_worker_art",
        title: "Hilo de artefactos",
        status: "ready_for_review",
        branch: "feat/artifacts",
        prUrl: "https://github.com/rechedev9/opencode-loom/pull/77",
        prInfo: makePrInfo({ state: "OPEN", checkStatus: "passing" }),
      }),
    );

    const harness = createV06MockHarness(workDir);
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const existing = await harness.callRpc("readArtifactContent", {
        projectID: "proj_art",
        artifactID: "art_plan",
      });
      assert.equal(readProp(readProp(existing, "artifact"), "id"), "art_plan");
      assert.equal(readProp(existing, "content"), planContent);
      assert.equal(readProp(existing, "truncated"), false);
      assert.equal(readProp(existing, "missing"), false);

      const big = await harness.callRpc("readArtifactContent", {
        projectID: "proj_art",
        artifactID: "art_big",
      });
      assert.equal(readProp(readProp(big, "artifact"), "id"), "art_big");
      assert.equal(readProp(big, "truncated"), true);
      assert.equal(readProp(big, "missing"), false);
      const bigReturned = readProp(big, "content");
      assert.equal(typeof bigReturned, "string");
      if (typeof bigReturned === "string") {
        assert.equal(bigReturned.length, 65536);
        assert.equal(bigReturned, bigContent.slice(0, 65536));
      }

      const exact = await harness.callRpc("readArtifactContent", {
        projectID: "proj_art",
        artifactID: "art_exact",
      });
      assert.equal(readProp(exact, "truncated"), false);
      assert.equal(readProp(exact, "missing"), false);
      assert.equal(readProp(exact, "content"), exactContent);

      const missing = await harness.callRpc("readArtifactContent", {
        projectID: "proj_art",
        artifactID: "art_missing",
      });
      assert.equal(readProp(readProp(missing, "artifact"), "id"), "art_missing");
      assert.equal(readProp(missing, "content"), "");
      assert.equal(readProp(missing, "truncated"), false);
      assert.equal(readProp(missing, "missing"), true);

      const missingProject = await harness.callRpc("readArtifactContent", {
        projectID: "proj_missing",
        artifactID: "art_plan",
      });
      assert.equal(readProp(missingProject, "type"), "not_found");

      const missingArtifact = await harness.callRpc("readArtifactContent", {
        projectID: "proj_art",
        artifactID: "art_missing_id",
      });
      assert.equal(readProp(missingArtifact, "type"), "not_found");
      assert.equal(
        readProp(readProp(missingArtifact, "data"), "artifactID"),
        "art_missing_id",
      );

      const exported = await harness.callRpc("exportProjectHandoff", {
        projectID: "proj_art",
      });
      const markdown = readProp(exported, "markdown");
      assert.equal(typeof markdown, "string");
      if (typeof markdown === "string") {
        assert.match(markdown, /^# HANDOFF: Alpha Export\n/);
        assert.ok(markdown.includes("## Objetivo\nExportar handoff"));
        assert.ok(markdown.includes("## Instrucciones\nMantén los artefactos"));
        assert.ok(markdown.includes("- **handoff**: Incluye artefactos"));
        assert.ok(markdown.includes("Hilo de artefactos"));
        assert.ok(markdown.includes("Rama: `feat/artifacts`"));
        assert.ok(
          markdown.includes(
            "PR: https://github.com/rechedev9/opencode-loom/pull/77 (OPEN, CI: passing)",
          ),
        );
        assert.ok(markdown.includes("- [file] **Plan**: `docs/plan.md`"));
        assert.ok(
          markdown.includes("- **Plan** (`notes/plan.md`): Plan del proyecto"),
        );
        assert.ok(markdown.endsWith("\n"));
      }
      assert.equal(readProp(exported, "suggestedFilename"), "HANDOFF-alpha-export.md");

      const missingExport = await harness.callRpc("exportProjectHandoff", {
        projectID: "proj_missing",
      });
      assert.equal(readProp(missingExport, "type"), "not_found");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});
