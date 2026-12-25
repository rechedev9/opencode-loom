import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import {
  buildActiveStep,
  extractTimelineAndTodos,
  formatModelRef,
  isSameDir,
  normalizeDir,
  parseModelRef,
  projectLocation,
  setupProjectsPlugin,
  threadLocation,
  type ProjectsPluginContext,
} from "./index.ts";
import { ProjectsRpc } from "./rpc.ts";
import { ProjectStore } from "./store.ts";
import type { ProjectRecord, ThreadRecord } from "./types.ts";

type SessionInfo = Awaited<ReturnType<Plugin.Context["session"]["get"]>>;
type ContextMessages = Awaited<ReturnType<Plugin.Context["session"]["context"]>>;
type RegisterParam = Parameters<Plugin.Context["rpc"]["register"]>;
type RpcHandlerMap = Record<
  string,
  (
    input: unknown,
    context: {
      signal: AbortSignal;
      error: (type: string, message: string, data?: unknown) => { __rpcError: true; type: string; message: string; data?: unknown };
    },
  ) => Promise<unknown>
>;

function makeSessionInfo(id: string, directory: string, model?: { providerID: string; id: string; variant?: string }): SessionInfo {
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
    goal: "Construir backend v0.3",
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
    goal: "Implementar mejoras v0.3",
    status: "working",
    subtitle: "Editando src/index.ts",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

interface MockEventChannel {
  push: (event: { readonly type: string; readonly sessionID?: string; readonly data?: Record<string, unknown> }) => void;
  close: () => void;
}

function createMockHarness(directory: string) {
  const sessions = new Map<string, SessionInfo>();
  const contextBySession = new Map<string, ContextMessages>();
  const prompts: Array<{ sessionID: string; text: string }> = [];
  const synthetics: Array<{ sessionID: string; text: string }> = [];
  const instructionsPuts: Array<{ sessionID: string; key: string; value: unknown }> = [];
  const switchedModels: Array<{ sessionID: string; model: { providerID: string; id: string; variant?: string } }> = [];
  const createdSessions: Array<{
    id: string;
    directory?: string;
    model?: { providerID: string; id: string; variant?: string };
    metadata?: Record<string, unknown>;
  }> = [];
  const rpcEvents: Array<{ name: string; payload: unknown }> = [];
  const failPromptSessions = new Set<string>();
  const failSwitchModelSessions = new Set<string>();
  const failInterruptSessions = new Set<string>();
  const failCreateDirectories = new Set<string>();
  let nextSessionSeq = 1;

  const handlers: RpcHandlerMap = {};
  const eventQueue: Array<{ readonly type: string; readonly sessionID?: string; readonly data?: Record<string, unknown> }> = [];
  let waitingResolve: (() => void) | undefined;
  let closed = false;

  const eventChannel: MockEventChannel = {
    push(event) {
      eventQueue.push(event);
      if (waitingResolve) {
        const resolve = waitingResolve;
        waitingResolve = undefined;
        resolve();
      }
    },
    close() {
      closed = true;
      if (waitingResolve) {
        const resolve = waitingResolve;
        waitingResolve = undefined;
        resolve();
      }
    },
  };

  const rpcRegister: ProjectsPluginContext["rpc"]["register"] = async (definition, registeredHandlers) => {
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

  const subscribeEvents: ProjectsPluginContext["event"]["subscribe"] = (options) => {
    const signal = options?.signal;
    return {
      async *[Symbol.asyncIterator]() {
        while (!signal?.aborted) {
          while (eventQueue.length === 0 && !closed && !signal?.aborted) {
            await new Promise<void>((resolve) => {
              waitingResolve = resolve;
              signal?.addEventListener("abort", () => resolve(), { once: true });
            });
          }
          if (signal?.aborted || (closed && eventQueue.length === 0)) {
            return;
          }
          const nextEvent = eventQueue.shift();
          if (!nextEvent) continue;
          if (!options?.types || options.types.some((allowed) => allowed === nextEvent.type)) {
            yield nextEvent;
          }
        }
      },
    };
  };

  const ctx: ProjectsPluginContext = {
    location: { directory },
    session: {
      create: async (input) => {
        const targetDir = input?.location?.directory ?? directory;
        if (failCreateDirectories.has(targetDir)) {
          throw new Error(`LocationNotFoundError: ${targetDir}`);
        }
        const id = `ses_created_${nextSessionSeq}`;
        nextSessionSeq += 1;
        const model = input?.model ?? undefined;
        const metadata = input?.metadata ?? undefined;
        const info = makeSessionInfo(id, targetDir, model);
        sessions.set(id, info);
        createdSessions.push({
          id,
          directory: targetDir,
          model,
          metadata,
        });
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
      switchModel: async (input) => {
        if (failSwitchModelSessions.has(input.sessionID) || !sessions.has(input.sessionID)) {
          throw new Error(`SessionNotFoundError: ${input.sessionID}`);
        }
        switchedModels.push({ sessionID: input.sessionID, model: input.model });
        const existing = sessions.get(input.sessionID);
        if (existing) {
          sessions.set(input.sessionID, { ...existing, model: input.model });
        }
      },
      prompt: async (input) => {
        if (failPromptSessions.has(input.sessionID) || !sessions.has(input.sessionID)) {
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
        synthetics.push({ sessionID: input.sessionID, text: input.text });
        return {
          id: "msg_syn_1",
          sessionID: input.sessionID,
          time: { created: Date.now() },
          type: "synthetic",
          payload: { text: input.text },
          delivery: "queue",
        };
      },
      interrupt: async (input) => {
        if (failInterruptSessions.has(input.sessionID) || !sessions.has(input.sessionID)) {
          throw new Error(`SessionNotFoundError: ${input.sessionID}`);
        }
        return { interrupted: true };
      },
      update: async () => undefined,
      context: async (input) => {
        if (!sessions.has(input.sessionID)) {
          throw new Error(`SessionNotFoundError: ${input.sessionID}`);
        }
        return contextBySession.get(input.sessionID) ?? [];
      },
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
      transform: async () => ({ dispose: async () => undefined }),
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

  // Reference unused RegisterParam type to verify strict signature compatibility.
  const _checkReg: RegisterParam[0] = ProjectsRpc;
  void _checkReg;

  return {
    ctx,
    sessions,
    contextBySession,
    prompts,
    synthetics,
    instructionsPuts,
    switchedModels,
    createdSessions,
    rpcEvents,
    failPromptSessions,
    failSwitchModelSessions,
    failInterruptSessions,
    failCreateDirectories,
    eventChannel,
    callRpc,
  };
}

test("normalizeDir y isSameDir normalizan separadores, trailing slash y case en Windows", () => {
  assert.equal(normalizeDir("C:\\Users\\Dev\\Projects\\App\\", "win32"), "c:/users/dev/projects/app");
  assert.equal(normalizeDir("c:/users/dev/projects/app", "win32"), "c:/users/dev/projects/app");
  assert.equal(normalizeDir("C:\\Users\\Dev\\foo\\..\\Projects\\App", "win32"), "c:/users/dev/projects/app");
  assert.equal(normalizeDir("C:\\", "win32"), "c:/");
  assert.equal(normalizeDir("/Users/Dev/Repo/", "darwin"), "/Users/Dev/Repo");
  assert.equal(normalizeDir("/", "linux"), "/");

  assert.equal(isSameDir("C:\\Repos\\Alpha\\", "c:/repos/alpha", "win32"), true);
  assert.equal(isSameDir("C:\\Repos\\Alpha", "C:\\Repos\\Beta", "win32"), false);
  assert.equal(isSameDir("/home/Dev/Repo", "/home/dev/repo", "linux"), false);
  assert.equal(isSameDir("/home/dev/repo/", "/home/dev/repo", "linux"), true);
});

test("threadLocation y projectLocation resuelven el directorio correcto", () => {
  assert.deepEqual(threadLocation({ directory: "C:\\Repos\\App" }), {
    location: { directory: "C:\\Repos\\App" },
  });
  assert.deepEqual(
    threadLocation({ directory: "C:\\Repos\\App", worktreeDirectory: "C:\\Worktrees\\feat-1" }),
    { location: { directory: "C:\\Worktrees\\feat-1" } },
  );
  assert.deepEqual(projectLocation({ directory: "C:\\Repos\\App" }), {
    location: { directory: "C:\\Repos\\App" },
  });
});

test("parseModelRef y formatModelRef manejan provider/model y #variant", () => {
  const parsed = parseModelRef("anthropic/claude-sonnet-4#high");
  assert.deepEqual(parsed, { providerID: "anthropic", id: "claude-sonnet-4", variant: "high" });
  assert.equal(formatModelRef(parsed), "anthropic/claude-sonnet-4#high");
  assert.equal(parseModelRef("invalid-without-slash"), undefined);
  assert.equal(parseModelRef("   "), undefined);
});

test("extractTimelineAndTodos filtra ruido técnico y extrae los todos más recientes", () => {
  const messages: ContextMessages = [
    {
      id: "m_sys",
      type: "system",
      text: "Instructions updated for session",
      time: { created: 100 },
    },
    {
      id: "m_syn",
      type: "synthetic",
      text: "Internal synthetic event",
      description: "Synthetic notice",
      time: { created: 105 },
    },
    {
      id: "m_user_1",
      type: "user",
      text: "Implementa la checklist del hilo",
      time: { created: 110 },
    },
    {
      id: "m_user_noise",
      type: "user",
      text: "Instructions updated automatically",
      time: { created: 115 },
    },
    {
      id: "m_asst_tools_only",
      type: "assistant",
      agent: "project-worker",
      model: { providerID: "google-ai-plan", id: "gemini-4-neon" },
      time: { created: 120 },
      content: [
        {
          type: "tool",
          id: "call_1",
          name: "read",
          state: {
            status: "completed",
            input: { path: "src/index.ts" },
            content: [{ type: "text", text: "ok" }],
          },
          time: { created: 120 },
        },
        {
          type: "tool",
          id: "call_2",
          name: "todowrite",
          state: {
            status: "completed",
            input: {
              todos: [
                { id: "t1", content: "Leer código", status: "in_progress" },
                { id: "t2", content: "Escribir tests", status: "pending" },
              ],
            },
            content: [{ type: "text", text: "ok" }],
          },
          time: { created: 121 },
        },
      ],
    },
    {
      id: "m_shell",
      type: "shell",
      shellID: "sh_1",
      status: "exited",
      command: "pnpm test",
      output: { output: "ok", cursor: 2, size: 2, truncated: false },
      exit: 0,
      time: { created: 125 },
    },
    {
      id: "m_asst_noise",
      type: "assistant",
      agent: "project-worker",
      model: { providerID: "google-ai-plan", id: "gemini-4-neon" },
      time: { created: 128 },
      content: [{ type: "text", text: "Herramientas: read, edit" }],
    },
    {
      id: "m_asst_final",
      type: "assistant",
      agent: "project-worker",
      model: { providerID: "google-ai-plan", id: "gemini-4-neon" },
      time: { created: 130 },
      content: [
        {
          type: "tool",
          id: "call_3",
          name: "todowrite",
          state: {
            status: "running",
            input: {
              todos: [
                { id: "t1", content: "Leer código", status: "completed" },
                { id: "t2", content: "Escribir tests", status: "in_progress" },
                { id: "t3", content: "Cancelar obsoleto", status: "canceled" },
              ],
            },
            metadata: {},
          },
          time: { created: 130 },
        },
        {
          type: "text",
          text: "He implementado el parser de checklist y limpiado el timeline.",
        },
      ],
    },
    {
      id: "m_switch",
      type: "model-switched",
      model: { providerID: "openai", id: "gpt-5", variant: "high" },
      time: { created: 140 },
    },
  ];

  const extracted = extractTimelineAndTodos(messages);

  assert.deepEqual(extracted.messages, [
    {
      id: "m_user_1",
      role: "user",
      text: "Implementa la checklist del hilo",
      createdAt: 110,
    },
    {
      id: "m_asst_final",
      role: "assistant",
      text: "He implementado el parser de checklist y limpiado el timeline.",
      createdAt: 130,
    },
  ]);

  assert.deepEqual(extracted.todos, [
    { id: "t1", content: "Leer código", status: "completed" },
    { id: "t2", content: "Escribir tests", status: "in_progress" },
    { id: "t3", content: "Cancelar obsoleto", status: "cancelled" },
  ]);

  assert.equal(extracted.latestModel, "openai/gpt-5#high");
});

test("buildActiveStep devuelve label y startedAt solo cuando status === working", () => {
  assert.deepEqual(
    buildActiveStep({ status: "working", subtitle: "Ejecutando tests", updatedAt: 5000 }, 4200),
    { label: "Ejecutando tests", startedAt: 4200 },
  );
  assert.deepEqual(
    buildActiveStep({ status: "working", subtitle: "  ", updatedAt: 5000 }),
    { label: "Trabajando...", startedAt: 5000 },
  );
  assert.equal(buildActiveStep({ status: "idle", subtitle: "Turno terminado", updatedAt: 5000 }), null);
  assert.equal(buildActiveStep({ status: "resolved", subtitle: "Resuelto", updatedAt: 5000 }), null);
});

test("multi-workspace: solo la instancia dueña de la carpeta procesa eventos y auto-resolve", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-multi-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    const oldUpdatedAt = Date.now() - 10 * 24 * 60 * 60 * 1000;
    await store.saveProject(makeProject({ id: "proj_alpha", directory: "C:\\Repos\\Alpha" }));
    await store.saveProject(
      makeProject({
        id: "proj_beta",
        name: "Beta",
        directory: "C:\\Repos\\Beta",
        coordinatorSessionID: "ses_coord_beta",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_alpha_live",
        projectID: "proj_alpha",
        sessionID: "ses_alpha_live",
        directory: "C:\\Repos\\Alpha",
        status: "working",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_beta_stale",
        projectID: "proj_beta",
        sessionID: "ses_beta_stale",
        directory: "C:\\Repos\\Beta",
        status: "idle",
        updatedAt: oldUpdatedAt,
      }),
    );

    const alpha = createMockHarness("c:/repos/alpha/");
    const beta = createMockHarness("C:\\Repos\\Beta");
    alpha.sessions.set("ses_alpha_live", makeSessionInfo("ses_alpha_live", "C:\\Repos\\Alpha"));
    beta.sessions.set("ses_alpha_live", makeSessionInfo("ses_alpha_live", "C:\\Repos\\Alpha"));

    const disposeAlpha = await setupProjectsPlugin(alpha.ctx, new ProjectStore(statePath));
    const disposeBeta = await setupProjectsPlugin(beta.ctx, new ProjectStore(statePath));

    try {
      // Both instances receive the same broadcast event for ses_alpha_live.
      alpha.eventChannel.push({ type: "session.execution.succeeded", sessionID: "ses_alpha_live" });
      beta.eventChannel.push({ type: "session.execution.succeeded", sessionID: "ses_alpha_live" });

      // Wait deterministically for async event handling and startup auto-resolve.
      const deadline = Date.now() + 2000;
      let updatedAlphaThread = await store.getThread("thr_alpha_live");
      let updatedBetaStale = await store.getThread("thr_beta_stale");
      while (
        Date.now() < deadline &&
        (updatedAlphaThread?.status !== "idle" || updatedBetaStale?.status !== "resolved")
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        updatedAlphaThread = await store.getThread("thr_alpha_live");
        updatedBetaStale = await store.getThread("thr_beta_stale");
      }

      assert.ok(updatedAlphaThread);
      assert.equal(updatedAlphaThread.status, "idle");
      assert.equal(alpha.synthetics.length, 1);
      assert.equal(beta.synthetics.length, 0);

      // Beta auto-resolved its own stale idle thread; Alpha did not touch Beta's project.
      assert.ok(updatedBetaStale);
      assert.equal(updatedBetaStale.status, "resolved");
      assert.equal(
        alpha.rpcEvents.some((evt) => Reflect.get(Object(evt.payload), "projectID") === "proj_beta"),
        false,
      );
    } finally {
      alpha.eventChannel.close();
      beta.eventChannel.close();
      await disposeAlpha();
      await disposeBeta();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("sendToThread recrea automáticamente la sesión worker si ctx.session.prompt falla", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-recover-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(makeProject({ id: "proj_1", directory: "C:\\Repos\\Alpha" }));
    await store.saveThread(
      makeThread({
        id: "thr_recover",
        projectID: "proj_1",
        sessionID: "ses_deleted",
        title: "Fix multi-workspace",
        goal: "Corregir HTTP 500 al enviar mensajes",
        directory: "C:\\Repos\\Alpha",
        worktreeDirectory: "C:\\Worktrees\\fix-500",
        model: "anthropic/claude-sonnet-4#high",
        lastReportedSummary: "Ya identifiqué la causa del 500 en sendToThread.",
        status: "idle",
      }),
    );

    const harness = createMockHarness("C:\\Repos\\Alpha");
    // Intentionally do NOT register ses_deleted in harness.sessions so prompt fails.
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const result = await harness.callRpc("sendToThread", {
        threadID: "thr_recover",
        message: "Continúa con los tests",
      });
      assert.ok(typeof result === "object" && result !== null);
      const returnedThread = Reflect.get(result, "thread");
      assert.ok(typeof returnedThread === "object" && returnedThread !== null);
      const newSessionID = Reflect.get(returnedThread, "sessionID");
      assert.equal(newSessionID, "ses_created_1");

      assert.equal(harness.createdSessions.length, 1);
      assert.equal(harness.createdSessions[0].directory, "C:\\Worktrees\\fix-500");
      assert.deepEqual(harness.createdSessions[0].model, {
        providerID: "anthropic",
        id: "claude-sonnet-4",
        variant: "high",
      });

      const workerPut = harness.instructionsPuts.find((item) => item.sessionID === "ses_created_1");
      assert.ok(workerPut);
      assert.equal(typeof workerPut.value, "string");
      assert.match(String(workerPut.value), /Ya identifiqué la causa del 500 en sendToThread/);
      assert.match(String(workerPut.value), /Corregir HTTP 500 al enviar mensajes/);

      assert.deepEqual(harness.prompts, [{ sessionID: "ses_created_1", text: "Continúa con los tests" }]);

      const persisted = await store.getThread("thr_recover");
      assert.ok(persisted);
      assert.equal(persisted.sessionID, "ses_created_1");
      assert.equal(persisted.status, "working");
    } finally {
      harness.eventChannel.close();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("getThreadTimeline devuelve todos, activeStep y maneja sessionMissing sin lanzar error", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-timeline-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(makeProject());
    await store.saveThread(
      makeThread({
        id: "thr_live",
        sessionID: "ses_live",
        status: "working",
        subtitle: "Ejecutando pnpm test",
        updatedAt: 9000,
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_missing",
        sessionID: "ses_gone",
        status: "idle",
        model: "google-ai-plan/gemini-4-neon",
        lastReportedSummary: "Último resumen guardado",
      }),
    );

    const harness = createMockHarness("C:\\Repos\\Alpha");
    harness.sessions.set(
      "ses_live",
      makeSessionInfo("ses_live", "C:\\Repos\\Alpha", { providerID: "google-ai-plan", id: "gemini-4-neon" }),
    );
    harness.contextBySession.set("ses_live", [
      { id: "u1", type: "user", text: "Haz el cambio", time: { created: 100 } },
      { id: "s1", type: "system", text: "Instructions updated", time: { created: 101 } },
      {
        id: "a1",
        type: "assistant",
        agent: "project-worker",
        model: { providerID: "google-ai-plan", id: "gemini-4-neon" },
        time: { created: 102 },
        content: [
          {
            type: "tool",
            id: "tc1",
            name: "todowrite",
            state: {
              status: "completed",
              input: { todos: [{ id: "1", content: "Correr tests", status: "in_progress" }] },
              content: [{ type: "text", text: "ok" }],
            },
            time: { created: 102 },
          },
          { type: "text", text: "Voy a correr los tests ahora." },
        ],
      },
    ]);

    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const liveRes = await harness.callRpc("getThreadTimeline", { threadID: "thr_live", limit: 10 });
      assert.ok(typeof liveRes === "object" && liveRes !== null);
      assert.equal(Reflect.get(liveRes, "sessionMissing"), false);
      assert.equal(Reflect.get(liveRes, "model"), "google-ai-plan/gemini-4-neon");
      assert.deepEqual(Reflect.get(liveRes, "todos"), [
        { id: "1", content: "Correr tests", status: "in_progress" },
      ]);
      assert.deepEqual(Reflect.get(liveRes, "activeStep"), {
        label: "Ejecutando pnpm test",
        startedAt: 9000,
      });
      const liveMessages = Reflect.get(liveRes, "messages");
      assert.ok(Array.isArray(liveMessages));
      assert.equal(liveMessages.length, 2);

      const missingRes = await harness.callRpc("getThreadTimeline", { threadID: "thr_missing" });
      assert.ok(typeof missingRes === "object" && missingRes !== null);
      assert.equal(Reflect.get(missingRes, "sessionMissing"), true);
      assert.deepEqual(Reflect.get(missingRes, "messages"), []);
      assert.deepEqual(Reflect.get(missingRes, "todos"), []);
      assert.equal(Reflect.get(missingRes, "activeStep"), null);
      assert.equal(Reflect.get(missingRes, "model"), "google-ai-plan/gemini-4-neon");
    } finally {
      harness.eventChannel.close();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("setThreadModel cambia modelo en sesión y persiste en ThreadRecord incluso si la sesión falta", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-model-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(makeProject());
    await store.saveThread(makeThread({ id: "thr_m1", sessionID: "ses_m1" }));
    await store.saveThread(makeThread({ id: "thr_m2", sessionID: "ses_missing" }));

    const harness = createMockHarness("C:\\Repos\\Alpha");
    harness.sessions.set("ses_m1", makeSessionInfo("ses_m1", "C:\\Repos\\Alpha"));

    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const okRes = await harness.callRpc("setThreadModel", {
        threadID: "thr_m1",
        model: "openai/gpt-5#high",
      });
      assert.ok(typeof okRes === "object" && okRes !== null);
      assert.equal(Reflect.get(okRes, "model"), "openai/gpt-5#high");
      assert.deepEqual(harness.switchedModels, [
        { sessionID: "ses_m1", model: { providerID: "openai", id: "gpt-5", variant: "high" } },
      ]);
      const saved1 = await store.getThread("thr_m1");
      assert.equal(saved1?.model, "openai/gpt-5#high");

      // Missing session: switchModel throws internally, caught cleanly, model still persisted.
      const missingSessionRes = await harness.callRpc("setThreadModel", {
        threadID: "thr_m2",
        model: "anthropic/claude-opus-4",
      });
      assert.ok(typeof missingSessionRes === "object" && missingSessionRes !== null);
      assert.equal(Reflect.get(missingSessionRes, "model"), "anthropic/claude-opus-4");
      const saved2 = await store.getThread("thr_m2");
      assert.equal(saved2?.model, "anthropic/claude-opus-4");

      // Clearing model with empty string.
      const clearedRes = await harness.callRpc("setThreadModel", {
        threadID: "thr_m1",
        model: "   ",
      });
      assert.ok(typeof clearedRes === "object" && clearedRes !== null);
      assert.equal(Reflect.get(clearedRes, "model"), null);
      const savedCleared = await store.getThread("thr_m1");
      assert.equal(savedCleared?.model, undefined);

      // Invalid model string returns invalid_input RPC error.
      const invalidRes = await harness.callRpc("setThreadModel", {
        threadID: "thr_m1",
        model: "not-a-model-ref",
      });
      assert.ok(typeof invalidRes === "object" && invalidRes !== null);
      assert.equal(Reflect.get(invalidRes, "type"), "invalid_input");

      // Unknown thread returns not_found RPC error.
      const notFoundRes = await harness.callRpc("setThreadModel", {
        threadID: "thr_unknown",
        model: "openai/gpt-5",
      });
      assert.ok(typeof notFoundRes === "object" && notFoundRes !== null);
      assert.equal(Reflect.get(notFoundRes, "type"), "not_found");
    } finally {
      harness.eventChannel.close();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("stopThread no devuelve error si la sesión ya no existe", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-stop-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(makeProject());
    await store.saveThread(makeThread({ id: "thr_stop", sessionID: "ses_gone", status: "working" }));

    const harness = createMockHarness("C:\\Repos\\Alpha");
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const res = await harness.callRpc("stopThread", { threadID: "thr_stop" });
      assert.deepEqual(res, { interrupted: false });
      const updated = await store.getThread("thr_stop");
      assert.equal(updated?.status, "idle");
      assert.equal(updated?.subtitle, "Detenido");
    } finally {
      harness.eventChannel.close();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
