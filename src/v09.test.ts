import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import { buildPendingFormInfo, extractFormOptions, normalizeOptionalText } from "./forms.ts";
import { setupProjectsPlugin, type ProjectsPluginContext } from "./index.ts";
import { ProjectsRpc } from "./rpc.ts";
import { assertStrictJsonValue } from "./rpc-sanitize.ts";
import { prop, readNumber, readString } from "./server-helpers.ts";
import { ProjectStore } from "./store.ts";
import type { ProjectRecord, ThreadRecord } from "./types.ts";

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

interface MockEvent {
  readonly type: string;
  readonly sessionID?: string;
  readonly data?: Record<string, unknown>;
}

function makeSessionInfo(id: string, directory: string): SessionInfo {
  return {
    id,
    projectID: "proj_sys",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1000, updated: 1000 },
    location: { directory },
  };
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "proj_1",
    name: "Alpha",
    goal: "Construir v0.9",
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
    goal: "Implementar v0.9",
    status: "working",
    subtitle: "Iniciando",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function createV09Harness(directory: string) {
  const sessions = new Map<string, SessionInfo>();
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
  const eventQueue: MockEvent[] = [];
  const formListData: unknown[] = [];
  const formDetails = new Map<string, unknown>();
  const formListCalls: unknown[] = [];
  const formGetCalls: unknown[] = [];

  let toolBeforeInvoker: ((event: unknown) => Promise<void>) | undefined;
  let nextSessionSeq = 1;
  let closed = false;
  let waitingResolve: (() => void) | undefined;

  const pushEvent = (event: MockEvent): void => {
    eventQueue.push(event);
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = undefined;
      resolve();
    }
  };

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
          while (eventQueue.length === 0 && !closed && !signal?.aborted) {
            await new Promise<void>((resolve) => {
              waitingResolve = resolve;
              signal?.addEventListener("abort", () => resolve(), { once: true });
            });
          }
          if (signal?.aborted || (closed && eventQueue.length === 0)) return;
          const nextEvent = eventQueue.shift();
          if (!nextEvent) continue;
          if (!subOptions?.types || subOptions.types.some((allowed) => allowed === nextEvent.type)) {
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
        const id = `ses_created_${nextSessionSeq}`;
        nextSessionSeq += 1;
        const info = makeSessionInfo(id, targetDir);
        sessions.set(id, info);
        return info;
      },
      get: async (input) => {
        const existing = sessions.get(input.sessionID);
        if (!existing) throw new Error(`SessionNotFoundError: ${input.sessionID}`);
        return existing;
      },
      remove: async (input) => {
        sessions.delete(input.sessionID);
      },
      switchAgent: async () => undefined,
      switchModel: async () => undefined,
      prompt: async (input) => ({
        id: "msg_user_1",
        sessionID: input.sessionID,
        time: { created: 1000 },
        type: "user",
        payload: { text: input.text },
        delivery: "queue",
      }),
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
          time: { created: 1000 },
          type: "synthetic",
          payload: { text: input.text },
          delivery: "queue",
        };
      },
      interrupt: async () => ({ interrupted: true }),
      update: async () => undefined,
      context: async () => [],
      form: {
        list: async (input) => {
          formListCalls.push(input);
          return JSON.parse(JSON.stringify(formListData));
        },
        get: async (input) => {
          formGetCalls.push(input);
          const detail = formDetails.get(input.formID);
          if (detail === undefined) throw new Error("FormNotFoundError");
          return JSON.parse(JSON.stringify(detail));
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
              Promise.resolve(Reflect.apply(toolDef.execute, undefined, [input, context])),
            );
          },
          update: () => undefined,
          remove: () => undefined,
        });
        return { dispose: async () => undefined };
      },
      hook: async (name, handler) => {
        if (name === "execute.before") {
          toolBeforeInvoker = async (event) => {
            await Reflect.apply(handler, undefined, [event]);
          };
        }
        return { dispose: async () => undefined };
      },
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
    if (!handler) throw new Error(`RPC handler "${method}" must be registered`);
    const controller = new AbortController();
    return handler(input, {
      signal: controller.signal,
      error: (type, message, data) => ({ __rpcError: true, type, message, data }),
    });
  };

  const triggerToolBefore = async (input: {
    tool: string;
    sessionID: string;
    input: unknown;
  }): Promise<void> => {
    if (!toolBeforeInvoker) throw new Error("execute.before hook must be registered");
    await toolBeforeInvoker({
      tool: input.tool,
      sessionID: input.sessionID,
      input: input.input,
      codemode: false,
      agent: "project-worker",
      messageID: "msg_1",
      id: "call_1",
    });
  };

  const closeEvents = (): void => {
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
    synthetics,
    rpcEvents,
    formListData,
    formDetails,
    formListCalls,
    formGetCalls,
    callRpc,
    triggerToolBefore,
    pushEvent,
    closeEvents,
  };
}

async function withTempDir(
  prefix: string,
  run: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs: number = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for condition`);
}

async function readDiskThread(statePath: string, threadID: string): Promise<unknown> {
  const raw: unknown = JSON.parse(await fs.readFile(statePath, "utf8"));
  return prop(prop(raw, "threads"), threadID);
}

async function readDiskSubtitle(statePath: string, threadID: string): Promise<string | undefined> {
  return readString(await readDiskThread(statePath, threadID), "subtitle");
}

function isOwnPresent(value: unknown, key: string): boolean {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key);
}

test("v0.9 forms y contrato RPC: helpers puros, icon/color y thread opcional en updated", () => {
  assert.equal(normalizeOptionalText(undefined), undefined);
  assert.equal(normalizeOptionalText("   "), undefined);
  assert.equal(normalizeOptionalText("  🚀 "), "🚀");

  assert.deepEqual(
    extractFormOptions([
      "SQLite",
      { label: "JSON atómico", value: "json" },
      { title: "Solo title" },
      { value: "solo-value" },
      "   ",
      null,
    ]),
    ["SQLite", "JSON atómico", "Solo title", "solo-value"],
  );
  assert.equal(extractFormOptions([]), undefined);
  assert.equal(extractFormOptions("no-array"), undefined);

  const info = buildPendingFormInfo("form_1", "Elegir estrategia", [
    {
      key: "storage",
      title: "¿Qué almacenamiento usamos?",
      options: [{ label: "SQLite", value: "sqlite" }, "JSON"],
    },
  ]);
  assert.deepEqual(info, {
    formID: "form_1",
    title: "Elegir estrategia",
    fieldKey: "storage",
    question: "¿Qué almacenamiento usamos?",
    options: ["SQLite", "JSON"],
  });
  assert.deepEqual(buildPendingFormInfo("form_2", "Vacío", []), {
    formID: "form_2",
    title: "Vacío",
  });
  assert.deepEqual(buildPendingFormInfo("form_3", "Sin fields", undefined), {
    formID: "form_3",
    title: "Sin fields",
  });

  const createProps = prop(prop(prop(ProjectsRpc.methods, "createProject"), "input"), "properties");
  assert.ok(prop(createProps, "icon") !== undefined);
  assert.ok(prop(createProps, "color") !== undefined);
  const updateProps = prop(prop(prop(ProjectsRpc.methods, "updateProject"), "input"), "properties");
  assert.ok(prop(updateProps, "icon") !== undefined);
  assert.ok(prop(updateProps, "color") !== undefined);
  const eventProps = prop(prop(ProjectsRpc.events, "updated"), "schema");
  assert.ok(prop(prop(eventProps, "properties"), "thread") !== undefined);
});

test("v0.9 store: icon/color se persisten y listSummaries solo incluye los definidos", async () => {
  await withTempDir("opencode-projects-v09-icon-", async (dir) => {
    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);
    await store.saveProject(
      makeProject({ id: "proj_icon", icon: "🚀", color: "#ff00aa" }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_plain",
        name: "Plain",
        directory: "C:\\Repos\\Plain",
        coordinatorSessionID: "ses_coord_plain",
      }),
    );

    const persisted = await store.getProject("proj_icon");
    assert.ok(persisted);
    assert.equal(persisted.icon, "🚀");
    assert.equal(persisted.color, "#ff00aa");
    assertStrictJsonValue(persisted);

    const summaries = await store.listSummaries();
    const iconSummary = summaries.find((item) => item.id === "proj_icon");
    const plainSummary = summaries.find((item) => item.id === "proj_plain");
    assert.ok(iconSummary);
    assert.ok(plainSummary);
    assert.equal(iconSummary.icon, "🚀");
    assert.equal(iconSummary.color, "#ff00aa");
    assert.equal(isOwnPresent(plainSummary, "icon"), false);
    assert.equal(isOwnPresent(plainSummary, "color"), false);
    assertStrictJsonValue(summaries);
  });
});

test("v0.9 ProjectStore: mutateThreadSoft actualiza al instante, coalesce y flush/durable persisten", async () => {
  await withTempDir("opencode-projects-v09-soft-", async (dir) => {
    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);
    await store.saveProject(makeProject());
    await store.saveThread(
      makeThread({ id: "thr_soft", projectID: "proj_1", status: "working", subtitle: "Inicial" }),
    );

    const first = await store.mutateThreadSoft(
      "thr_soft",
      (current) => ({
        ...current,
        subtitle: "Actividad 1",
        touchedFiles: ["src/a.ts"],
        waitingReason: undefined,
      }),
      300,
    );
    assert.ok(first);
    assert.equal(first.subtitle, "Actividad 1");

    const immediate = await store.getThread("thr_soft");
    assert.equal(immediate?.subtitle, "Actividad 1");
    assert.equal(await readDiskSubtitle(statePath, "thr_soft"), "Inicial");

    await store.mutateThreadSoft(
      "thr_soft",
      (current) => ({ ...current, subtitle: "Actividad 2" }),
      300,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(await readDiskSubtitle(statePath, "thr_soft"), "Inicial");

    const durable = await store.mutateThread("thr_soft", (current) => ({
      ...current,
      status: "idle",
    }));
    assert.ok(durable);
    assert.equal(durable.subtitle, "Actividad 2");
    assert.equal(durable.status, "idle");
    assert.equal(await readDiskSubtitle(statePath, "thr_soft"), "Actividad 2");

    const diskAfterDurable = await readDiskThread(statePath, "thr_soft");
    assert.equal(readString(diskAfterDurable, "status"), "idle");
    assert.equal(isOwnPresent(diskAfterDurable, "waitingReason"), false);
    assertStrictJsonValue(diskAfterDurable);

    await store.mutateThreadSoft(
      "thr_soft",
      (current) => ({ ...current, subtitle: "Actividad 3" }),
      60000,
    );
    assert.equal(await readDiskSubtitle(statePath, "thr_soft"), "Actividad 2");
    await store.flush();
    assert.equal(await readDiskSubtitle(statePath, "thr_soft"), "Actividad 3");

    const missing = await store.mutateThreadSoft("thr_missing", (current) => current);
    assert.equal(missing, undefined);

    await store.mutateThreadSoft(
      "thr_soft",
      (current) => ({ ...current, subtitle: "Actividad 4" }),
      25,
    );
    await waitForCondition(async () => (await readDiskSubtitle(statePath, "thr_soft")) === "Actividad 4", 1500);

    const otherInstance = new ProjectStore(statePath);
    const reloaded = await otherInstance.getThread("thr_soft");
    assert.equal(reloaded?.subtitle, "Actividad 4");
    assert.equal(reloaded?.status, "idle");
  });
});

test("v0.9 RPC: createProject/updateProject sanitizan icon/color y listProjects los devuelve", async () => {
  await withTempDir("opencode-projects-v09-rpc-", async (dir) => {
    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);
    const harness = createV09Harness(path.join(dir, "repo"));
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const created = await harness.callRpc("createProject", {
        name: "  Proyecto Icono  ",
        directory: "C:\\Repos\\Icono",
        icon: "  🚀  ",
        color: "  #123456  ",
      });
      assertStrictJsonValue(created);
      const project = prop(prop(created, "snapshot"), "project");
      const projectID = readString(project, "id") ?? "";
      assert.ok(projectID.length > 0);
      assert.equal(readString(project, "icon"), "🚀");
      assert.equal(readString(project, "color"), "#123456");

      const plain = await harness.callRpc("createProject", {
        name: "Plain",
        directory: "C:\\Repos\\Plain",
        icon: "   ",
        color: "",
      });
      assertStrictJsonValue(plain);
      const plainProject = prop(prop(plain, "snapshot"), "project");
      const plainID = readString(plainProject, "id") ?? "";
      assert.ok(plainID.length > 0);
      assert.equal(isOwnPresent(plainProject, "icon"), false);
      assert.equal(isOwnPresent(plainProject, "color"), false);

      const updated = await harness.callRpc("updateProject", {
        projectID,
        icon: "  🧪  ",
        color: " #abcdef ",
      });
      assertStrictJsonValue(updated);
      const updatedProject = prop(prop(updated, "snapshot"), "project");
      assert.equal(readString(updatedProject, "icon"), "🧪");
      assert.equal(readString(updatedProject, "color"), "#abcdef");

      const kept = await harness.callRpc("updateProject", {
        projectID,
        goal: "Objetivo nuevo",
      });
      assertStrictJsonValue(kept);
      const keptProject = prop(prop(kept, "snapshot"), "project");
      assert.equal(readString(keptProject, "icon"), "🧪");
      assert.equal(readString(keptProject, "color"), "#abcdef");

      const cleared = await harness.callRpc("updateProject", {
        projectID,
        icon: "   ",
        color: "",
      });
      assertStrictJsonValue(cleared);
      const clearedProject = prop(prop(cleared, "snapshot"), "project");
      assert.equal(isOwnPresent(clearedProject, "icon"), false);
      assert.equal(isOwnPresent(clearedProject, "color"), false);

      const updatedPlain = await harness.callRpc("updateProject", {
        projectID: plainID,
        icon: "🔥",
        color: "#000000",
      });
      assertStrictJsonValue(updatedPlain);

      const listed = await harness.callRpc("listProjects", {});
      assertStrictJsonValue(listed);
      const projects = prop(listed, "projects");
      assert.ok(Array.isArray(projects));
      const summary = projects.find((item) => readString(item, "id") === plainID);
      assert.ok(summary);
      assert.equal(readString(summary, "icon"), "🔥");
      assert.equal(readString(summary, "color"), "#000000");

      const summaries = await store.listSummaries();
      const storedPlain = summaries.find((item) => item.id === plainID);
      assert.ok(storedPlain);
      assert.equal(storedPlain.icon, "🔥");
      assert.equal(storedPlain.color, "#000000");
    } finally {
      await dispose();
    }
  });
});

test("v0.9 getThreadTimeline enriquece pendingForms con fields inline, form.get y fallback", async () => {
  await withTempDir("opencode-projects-v09-forms-", async (dir) => {
    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);
    const repoDir = path.join(dir, "repo");
    await store.saveProject(makeProject({ directory: repoDir }));
    await store.saveThread(
      makeThread({
        id: "thr_forms",
        projectID: "proj_1",
        sessionID: "ses_worker_1",
        directory: repoDir,
        status: "waiting_on_you",
      }),
    );

    const harness = createV09Harness(repoDir);
    harness.sessions.set("ses_worker_1", makeSessionInfo("ses_worker_1", repoDir));
    harness.formListData.push(
      {
        id: "form_inline",
        sessionID: "ses_worker_1",
        title: "Inline",
        fields: [
          {
            key: "choice",
            title: "¿Cuál?",
            options: [
              { label: "SQLite", value: "sqlite" },
              { label: "JSON", value: "json" },
            ],
          },
        ],
      },
      {
        id: "form_remote",
        sessionID: "ses_worker_1",
        title: "Remota",
      },
      {
        id: "form_fallback",
        sessionID: "ses_worker_1",
        title: "Fallback",
      },
    );
    harness.formDetails.set("form_remote", {
      id: "form_remote",
      sessionID: "ses_worker_1",
      title: "Remota",
      fields: [
        {
          key: "answer",
          question: "¿Respuesta?",
          options: ["Sí", "No"],
        },
      ],
    });

    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const timeline = await harness.callRpc("getThreadTimeline", {
        threadID: "thr_forms",
        limit: 10,
      });
      assertStrictJsonValue(timeline);
      assert.equal(prop(timeline, "sessionMissing"), false);
      const forms = prop(timeline, "pendingForms");
      assert.ok(Array.isArray(forms));
      assert.deepEqual(forms, [
        {
          formID: "form_inline",
          title: "Inline",
          fieldKey: "choice",
          question: "¿Cuál?",
          options: ["SQLite", "JSON"],
        },
        {
          formID: "form_remote",
          title: "Remota",
          fieldKey: "answer",
          question: "¿Respuesta?",
          options: ["Sí", "No"],
        },
        { formID: "form_fallback", title: "Fallback" },
      ]);
      assert.equal(harness.formListCalls.length, 1);
      assert.equal(harness.formGetCalls.length, 2);
    } finally {
      await dispose();
    }
  });
});

test("v0.9 tool execute.before: soft en actividad normal, durable en cambio de estado y patch thread en updated", async () => {
  await withTempDir("opencode-projects-v09-hook-", async (dir) => {
    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);
    const repoDir = path.join(dir, "repo");
    await store.saveProject(makeProject({ directory: repoDir }));
    await store.saveThread(
      makeThread({
        id: "thr_hook",
        projectID: "proj_1",
        sessionID: "ses_worker_1",
        directory: repoDir,
        worktreeDirectory: repoDir,
        status: "working",
        subtitle: "Inicial",
      }),
    );

    const harness = createV09Harness(repoDir);
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      await harness.triggerToolBefore({
        tool: "edit",
        sessionID: "ses_worker_1",
        input: { path: "src/feature.ts" },
      });
      const afterSoft = await store.getThread("thr_hook");
      assert.ok(afterSoft);
      assert.equal(afterSoft.status, "working");
      assert.equal(afterSoft.subtitle, "Editando src/feature.ts");
      assert.equal(afterSoft.touchedFiles?.length, 1);
      assert.match(afterSoft.touchedFiles?.[0] ?? "", /src[\\/]feature\.ts$/);
      assert.equal(await readDiskSubtitle(statePath, "thr_hook"), "Inicial");

      const activityEvent = harness.rpcEvents.find(
        (event) => event.name === "updated" && readString(event.payload, "reason") === "thread_activity",
      );
      assert.ok(activityEvent);
      assertStrictJsonValue(activityEvent.payload);
      const patch = prop(activityEvent.payload, "thread");
      assert.equal(readString(patch, "id"), "thr_hook");
      assert.equal(readString(patch, "subtitle"), "Editando src/feature.ts");
      assert.equal(isOwnPresent(patch, "waitingReason"), false);

      await store.mutateThread("thr_hook", (current) => ({
        ...current,
        status: "idle",
        subtitle: "Inicial",
      }));
      await harness.triggerToolBefore({
        tool: "bash",
        sessionID: "ses_worker_1",
        input: { command: "pnpm test" },
      });
      const afterDurable = await store.getThread("thr_hook");
      assert.ok(afterDurable);
      assert.equal(afterDurable.status, "working");
      assert.equal(afterDurable.subtitle, "Ejecutando pnpm test");
      const diskAfterDurable = await readDiskThread(statePath, "thr_hook");
      assert.equal(readString(diskAfterDurable, "status"), "working");
      assert.equal(readString(diskAfterDurable, "subtitle"), "Ejecutando pnpm test");
    } finally {
      await dispose();
    }
  });
});

test("v0.9 notificaciones: reportes no urgentes se agrupan en un solo synthetic", async () => {
  await withTempDir("opencode-projects-v09-batch-", async (dir) => {
    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);
    const repoDir = path.join(dir, "repo");
    await store.saveProject(
      makeProject({
        id: "proj_batch",
        coordinatorSessionID: "ses_coord_batch",
        directory: repoDir,
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_batch_a",
        projectID: "proj_batch",
        sessionID: "ses_worker_a",
        title: "Hilo A",
        directory: repoDir,
        status: "working",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_batch_b",
        projectID: "proj_batch",
        sessionID: "ses_worker_b",
        title: "Hilo B",
        directory: repoDir,
        status: "working",
      }),
    );

    const harness = createV09Harness(repoDir);
    harness.sessions.set("ses_worker_a", makeSessionInfo("ses_worker_a", repoDir));
    harness.sessions.set("ses_worker_b", makeSessionInfo("ses_worker_b", repoDir));
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      notificationBatchWindowMs: 500,
    });
    try {
      harness.pushEvent({ type: "session.execution.succeeded", sessionID: "ses_worker_a" });
      harness.pushEvent({ type: "session.execution.succeeded", sessionID: "ses_worker_b" });
      await waitForCondition(async () => {
        const a = await store.getThread("thr_batch_a");
        const b = await store.getThread("thr_batch_b");
        return a?.status === "idle" && b?.status === "idle";
      }, 2000);
      assert.equal(harness.synthetics.length, 0);

      await waitForCondition(() => harness.synthetics.length >= 1, 2500);
      assert.equal(harness.synthetics.length, 1);
      const sent = harness.synthetics[0];
      assert.equal(sent.sessionID, "ses_coord_batch");
      assert.equal(sent.delivery, "queue");
      assert.equal(sent.resume, true);
      assert.equal(readString(sent.metadata, "kind"), "thread_report");
      assert.equal(readString(sent.metadata, "projectID"), "proj_batch");
      assert.equal(readNumber(sent.metadata, "batchSize"), 2);
      const threadIDs = prop(sent.metadata, "threadIDs");
      assert.ok(Array.isArray(threadIDs));
      assert.equal(threadIDs.length, 2);
      assert.match(sent.text, /Hilo A/);
      assert.match(sent.text, /Hilo B/);

      const threadA = await store.getThread("thr_batch_a");
      assert.ok((threadA?.lastNotifiedAt ?? 0) > 0);
    } finally {
      await dispose();
    }
  });
});

test("v0.9 notificaciones: waiting_on_you se envía al instante sin esperar la ventana", async () => {
  await withTempDir("opencode-projects-v09-immediate-", async (dir) => {
    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);
    const repoDir = path.join(dir, "repo");
    await store.saveProject(
      makeProject({
        id: "proj_now",
        coordinatorSessionID: "ses_coord_now",
        directory: repoDir,
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_now",
        projectID: "proj_now",
        sessionID: "ses_worker_now",
        title: "Hilo urgente",
        directory: repoDir,
        status: "working",
      }),
    );

    const harness = createV09Harness(repoDir);
    harness.sessions.set("ses_worker_now", makeSessionInfo("ses_worker_now", repoDir));
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      notificationBatchWindowMs: 3000,
    });
    try {
      harness.pushEvent({ type: "permission.asked", sessionID: "ses_worker_now" });
      await waitForCondition(() => harness.synthetics.length >= 1, 1000);
      assert.equal(harness.synthetics.length, 1);
      const sent = harness.synthetics[0];
      assert.equal(sent.sessionID, "ses_coord_now");
      assert.equal(readString(sent.metadata, "kind"), "thread_report");
      assert.equal(readString(sent.metadata, "threadID"), "thr_now");
      assert.equal(readString(sent.metadata, "status"), "waiting_on_you");
      assert.match(sent.text, /Thread update/);
      assert.match(sent.text, /Esperando aprobación de permiso/);

      const thread = await store.getThread("thr_now");
      assert.equal(thread?.status, "waiting_on_you");
    } finally {
      await dispose();
    }
  });
});
