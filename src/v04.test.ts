import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import { setupProjectsPlugin, type ProjectsPluginContext } from "./index.ts";
import { ProjectsRpc } from "./rpc.ts";
import { ProjectStore } from "./store.ts";
import type { ContextItem, ProjectRecord, ThreadRecord } from "./types.ts";

type SessionInfo = Awaited<ReturnType<Plugin.Context["session"]["get"]>>;
type ContextMessages = Awaited<ReturnType<Plugin.Context["session"]["context"]>>;
type FormCreateFn = NonNullable<ProjectsPluginContext["session"]["form"]["create"]>;
type FormCreateInput = Parameters<FormCreateFn>[0];
type FormCreateOutput = Awaited<ReturnType<FormCreateFn>>;
type AutomationApi = NonNullable<NonNullable<ProjectsPluginContext["experimental"]>["automation"]>;
type AutomationInfo = Awaited<ReturnType<AutomationApi["list"]>>[number];
type AutomationCreateInput = Parameters<AutomationApi["create"]>[0];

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
    goal: "Construir v0.4",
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
    goal: "Implementar mejoras v0.4",
    status: "working",
    subtitle: "Editando src/index.ts",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function createV04MockHarness(
  directory: string,
  options: {
    readonly enableFormCreate?: boolean;
    readonly formCreateShouldThrow?: boolean;
    readonly automationMode?: "active" | "unsupported" | "error";
  } = {},
) {
  const sessions = new Map<string, SessionInfo>();
  const contextBySession = new Map<string, ContextMessages>();
  const prompts: Array<{ sessionID: string; text: string }> = [];
  const synthetics: Array<{
    sessionID: string;
    description?: string | null;
    text: string;
    metadata?: Record<string, unknown>;
    delivery?: string | null;
    resume?: boolean | null;
  }> = [];
  const instructionsPuts: Array<{ sessionID: string; key: string; value: unknown }> = [];
  const createdSessions: Array<{
    id: string;
    title?: string | null;
    directory?: string;
    model?: { providerID: string; id: string; variant?: string };
    metadata?: Record<string, unknown>;
  }> = [];
  const createdForms: Array<FormCreateInput> = [];
  const automationsStore = new Map<string, AutomationInfo>();
  const automationCreateCalls: Array<AutomationCreateInput> = [];
  const automationDeleteCalls: Array<string> = [];
  const rpcEvents: Array<{ name: string; payload: unknown }> = [];
  let nextSessionSeq = 1;
  let nextFormSeq = 1;
  let nextAutomationSeq = 1;

  const handlers: RpcHandlerMap = {};
  const toolHandlers = new Map<
    string,
    (input: unknown, context: Record<string, unknown>) => Promise<unknown>
  >();
  const commandHandlers = new Map<
    string,
    (invocation: {
      sessionID: string;
      prompt: { text: string };
      delivery: string;
    }) => Promise<void>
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

  const enableFormCreate = options.enableFormCreate ?? true;
  const automationMode = options.automationMode ?? "active";

  const formCreate: FormCreateFn = async (input) => {
    if (options.formCreateShouldThrow) {
      throw new Error("FormCreateFailed");
    }
    createdForms.push(input);
    const id = `form_${nextFormSeq}`;
    nextFormSeq += 1;
    const created: FormCreateOutput = {
      id,
      sessionID: input.sessionID,
      title: input.title,
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      fields: [
        {
          key: input.fields[0].key,
          type: "string",
          ...(input.fields[0].title !== undefined ? { title: input.fields[0].title } : {}),
        },
      ],
    };
    return created;
  };

  const toAutomationAction = (input: AutomationCreateInput): AutomationInfo["action"] => {
    switch (input.action.type) {
      case "prompt":
        return {
          type: "prompt",
          prompt: input.action.prompt,
          to: input.action.to ?? { session: input.sessionID ?? "ses_unknown" },
        };
      case "shell":
        return {
          type: "shell",
          command: input.action.command,
        };
      case "code":
        return {
          type: "code",
          code: input.action.code,
        };
    }
  };

  const automationApi: AutomationApi = {
    create: async (input) => {
      if (automationMode === "error") {
        throw new Error("Automations disabled in test host");
      }
      automationCreateCalls.push(input);
      const id = `auto_${nextAutomationSeq}`;
      nextAutomationSeq += 1;
      const now = Date.now();
      const info: AutomationInfo = {
        id,
        name: input.name,
        projectID: "proj_sys",
        ...(input.sessionID !== undefined ? { sessionID: input.sessionID } : {}),
        directory: input.directory ?? directory,
        trigger: input.trigger,
        tz: "UTC",
        action: toAutomationAction(input),
        status: "active",
        runCount: 0,
        ...(input.state !== undefined ? { state: input.state } : {}),
        time: { created: now, updated: now },
      };
      automationsStore.set(id, info);
      return info;
    },
    list: async () => {
      if (automationMode === "error") {
        throw new Error("Automations list failed");
      }
      return Array.from(automationsStore.values());
    },
    delete: async (input) => {
      if (automationMode === "error") {
        throw new Error("Automations delete failed");
      }
      automationDeleteCalls.push(input.automationID);
      automationsStore.delete(input.automationID);
    },
  };

  const ctx: ProjectsPluginContext = {
    location: { directory },
    session: {
      create: async (input) => {
        const targetDir = input?.location?.directory ?? directory;
        const id = `ses_created_${nextSessionSeq}`;
        nextSessionSeq += 1;
        const model = input?.model ?? undefined;
        const metadata = input?.metadata ?? undefined;
        const info = makeSessionInfo(id, targetDir, model);
        sessions.set(id, info);
        createdSessions.push({
          id,
          title: input?.title,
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
        ...(enableFormCreate ? { create: formCreate } : {}),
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
    command: {
      transform: async (transform) => {
        await transform({
          add: (definition) => {
            commandHandlers.set(definition.name, (invocation) =>
              Promise.resolve(Reflect.apply(definition.execute, undefined, [invocation])),
            );
          },
        });
        return { dispose: async () => undefined };
      },
    },
    tool: {
      transform: async (transform) => {
        await transform({
          list: () => [],
          get: () => undefined,
          namespace: () => undefined,
          add: (tool) => {
            toolHandlers.set(tool.name, (input, context) =>
              Promise.resolve(Reflect.apply(tool.execute, undefined, [input, context])),
            );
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
    ...(automationMode !== "unsupported"
      ? {
          experimental: {
            automation: automationApi,
          },
        }
      : {}),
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

  const callTool = async (
    name: string,
    input: unknown,
    toolCtx: { sessionID: string; messageID?: string },
  ): Promise<unknown> => {
    const fn = toolHandlers.get(name);
    assert.ok(fn, `Tool "${name}" must be registered`);
    const controller = new AbortController();
    return fn(input, {
      sessionID: toolCtx.sessionID,
      agent: "project-coordinator",
      messageID: toolCtx.messageID ?? "msg_default_1",
      id: "call_default_1",
      signal: controller.signal,
      progress: async () => undefined,
      tool: {
        call: async () => {
          throw new Error("Nested tool call not mocked");
        },
      },
    });
  };

  const callCommand = async (name: string, sessionID: string, text: string): Promise<void> => {
    const fn = commandHandlers.get(name);
    assert.ok(fn, `Command "${name}" must be registered`);
    await fn({
      sessionID,
      prompt: { text },
      delivery: "queue",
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
    contextBySession,
    prompts,
    synthetics,
    instructionsPuts,
    createdSessions,
    createdForms,
    automationsStore,
    automationCreateCalls,
    automationDeleteCalls,
    rpcEvents,
    callRpc,
    callTool,
    callCommand,
    closeEvents,
  };
}

function readToolContent(result: unknown): string {
  assert.ok(typeof result === "object" && result !== null);
  const content = Reflect.get(result, "content");
  assert.equal(typeof content, "string");
  return String(content);
}

test("1. addContextItem y removeContextItem atómicos en ProjectStore y vía RPC", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-ctx-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(makeProject({ id: "proj_ctx", coordinatorSessionID: "ses_coord_ctx" }));

    const itemA: ContextItem = {
      id: "ctx_a",
      kind: "repo",
      label: "Repo A",
      target: "C:\\Repos\\A",
      addedAt: 100,
    };
    const itemB: ContextItem = {
      id: "ctx_b",
      kind: "file",
      label: "README",
      target: "README.md",
      addedAt: 101,
    };
    const itemC: ContextItem = {
      id: "ctx_c",
      kind: "url",
      label: "Docs",
      target: "https://example.com/docs",
      addedAt: 102,
    };

    // Concurrent atomic mutations must not lose any item.
    await Promise.all([
      store.addContextItem("proj_ctx", itemA),
      store.addContextItem("proj_ctx", itemB),
      store.addContextItem("proj_ctx", itemC),
    ]);

    const afterConcurrentAdds = await store.getProject("proj_ctx");
    assert.ok(afterConcurrentAdds);
    assert.equal(afterConcurrentAdds.contextItems.length, 3);
    assert.deepEqual(
      afterConcurrentAdds.contextItems.map((i) => i.id).sort(),
      ["ctx_a", "ctx_b", "ctx_c"],
    );

    // Deduplicates by (kind, target) when a new ID targets the same path.
    const dupTarget: ContextItem = {
      id: "ctx_b_dup",
      kind: "file",
      label: "README actualizado",
      target: "README.md",
      addedAt: 200,
    };
    const dedupProject = await store.addContextItem("proj_ctx", dupTarget);
    assert.ok(dedupProject);
    assert.equal(dedupProject.contextItems.length, 3);
    assert.equal(dedupProject.contextItems.some((i) => i.id === "ctx_b"), false);
    assert.equal(dedupProject.contextItems.some((i) => i.id === "ctx_b_dup" && i.label === "README actualizado"), true);

    // Missing project returns undefined without writing.
    assert.equal(await store.addContextItem("proj_missing", itemA), undefined);
    assert.equal(await store.removeContextItem("proj_missing", "ctx_a"), undefined);

    // Concurrent atomic removals in store.
    await Promise.all([
      store.removeContextItem("proj_ctx", "ctx_a"),
      store.removeContextItem("proj_ctx", "ctx_c"),
    ]);
    const afterRemoves = await store.getProject("proj_ctx");
    assert.ok(afterRemoves);
    assert.deepEqual(afterRemoves.contextItems.map((i) => i.id), ["ctx_b_dup"]);

    // Via RPC: validation, addContextItem, removeContextItem, context sync and events.
    const harness = createV04MockHarness("C:\\Repos\\Alpha");
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const invalidKind = await harness.callRpc("addContextItem", {
        projectID: "proj_ctx",
        kind: "invalid",
        label: "Bad",
        target: "foo",
      });
      assert.equal(Reflect.get(Object(invalidKind), "type"), "invalid_input");

      const addRpc = await harness.callRpc("addContextItem", {
        projectID: "proj_ctx",
        kind: "folder",
        label: "Source",
        target: "src/",
      });
      const addedSnapshot = Reflect.get(Object(addRpc), "snapshot");
      const addedProject = Reflect.get(Object(addedSnapshot), "project");
      const addedItems = Reflect.get(Object(addedProject), "contextItems");
      assert.ok(Array.isArray(addedItems));
      assert.equal(addedItems.length, 2);
      const folderItem = addedItems.find((item) => Reflect.get(Object(item), "kind") === "folder");
      assert.ok(folderItem);
      const folderItemID = String(Reflect.get(Object(folderItem), "id"));

      assert.equal(
        harness.rpcEvents.some(
          (evt) => evt.name === "updated" && Reflect.get(Object(evt.payload), "reason") === "context_item_added",
        ),
        true,
      );
      assert.equal(harness.instructionsPuts.length, 0);
      const savedAfterAdd = await store.getSnapshot("proj_ctx");
      assert.equal(
        savedAfterAdd?.project.contextItems.some((item) => item.label === "Source" && item.target === "src/"),
        true,
      );

      const removeRpc = await harness.callRpc("removeContextItem", {
        projectID: "proj_ctx",
        itemID: folderItemID,
      });
      const removedSnapshot = Reflect.get(Object(removeRpc), "snapshot");
      const removedProject = Reflect.get(Object(removedSnapshot), "project");
      const remainingItems = Reflect.get(Object(removedProject), "contextItems");
      assert.ok(Array.isArray(remainingItems));
      assert.equal(remainingItems.length, 1);
      assert.equal(
        harness.rpcEvents.some(
          (evt) => evt.name === "updated" && Reflect.get(Object(evt.payload), "reason") === "context_item_removed",
        ),
        true,
      );

      const missingRpc = await harness.callRpc("removeContextItem", {
        projectID: "proj_nonexistent",
        itemID: "ctx_1",
      });
      assert.equal(Reflect.get(Object(missingRpc), "type"), "not_found");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("2. Resolución de modelo por tier con precedencia explícito > modelTiers[tier] > threadModel y launchedByMessageID", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-tiers-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(
      makeProject({
        id: "proj_tiers",
        coordinatorSessionID: "ses_coord_tiers",
        threadModel: { providerID: "openai", modelID: "gpt-default" },
        modelTiers: {
          fast: { providerID: "google", modelID: "gemini-fast" },
          standard: { providerID: "anthropic", modelID: "claude-standard", variant: "medium" },
          heavy: { providerID: "anthropic", modelID: "claude-heavy", variant: "max" },
        },
      }),
    );

    const harness = createV04MockHarness("C:\\Repos\\Alpha");
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      // Case A: explicit model overrides both tier and project.threadModel.
      const resExplicit = await harness.callTool(
        "project_spawn_thread",
        {
          title: "Explicit wins",
          prompt: "Run explicit model",
          model: "custom/model-x#high",
          tier: "heavy",
        },
        { sessionID: "ses_coord_tiers", messageID: "msg_launch_explicit" },
      );
      const explicitJson: unknown = JSON.parse(readToolContent(resExplicit));
      const explicitThreadID = String(Reflect.get(Object(explicitJson), "threadID"));
      assert.equal(Reflect.get(Object(explicitJson), "model"), "custom/model-x#high");
      assert.equal(Reflect.get(Object(explicitJson), "tier"), "heavy");

      const savedExplicit = await store.getThread(explicitThreadID);
      assert.ok(savedExplicit);
      assert.equal(savedExplicit.model, "custom/model-x#high");
      assert.equal(savedExplicit.tier, "heavy");
      assert.equal(savedExplicit.launchedByMessageID, "msg_launch_explicit");

      // Case B: tier (fast / standard / heavy) overrides project.threadModel when model is omitted.
      const resFast = await harness.callTool(
        "project_spawn_thread",
        {
          title: "Fast tier",
          prompt: "Run fast",
          tier: "fast",
        },
        { sessionID: "ses_coord_tiers", messageID: "msg_launch_fast" },
      );
      const fastJson: unknown = JSON.parse(readToolContent(resFast));
      const fastThreadID = String(Reflect.get(Object(fastJson), "threadID"));
      assert.equal(Reflect.get(Object(fastJson), "model"), "google/gemini-fast");
      assert.equal(Reflect.get(Object(fastJson), "tier"), "fast");
      const savedFast = await store.getThread(fastThreadID);
      assert.equal(savedFast?.launchedByMessageID, "msg_launch_fast");

      const resStandard = await harness.callTool(
        "project_spawn_thread",
        {
          title: "Standard tier",
          prompt: "Run standard",
          tier: "standard",
        },
        { sessionID: "ses_coord_tiers", messageID: "msg_launch_standard" },
      );
      const standardJson: unknown = JSON.parse(readToolContent(resStandard));
      assert.equal(Reflect.get(Object(standardJson), "model"), "anthropic/claude-standard#medium");

      // Case C: no model and no tier falls back to project.threadModel.
      const resFallback = await harness.callTool(
        "project_spawn_thread",
        {
          title: "Default fallback",
          prompt: "Run default",
        },
        { sessionID: "ses_coord_tiers", messageID: "msg_launch_default" },
      );
      const fallbackJson: unknown = JSON.parse(readToolContent(resFallback));
      const fallbackThreadID = String(Reflect.get(Object(fallbackJson), "threadID"));
      assert.equal(Reflect.get(Object(fallbackJson), "model"), "openai/gpt-default");
      assert.equal(Reflect.get(Object(fallbackJson), "tier"), null);
      const savedFallback = await store.getThread(fallbackThreadID);
      assert.equal(savedFallback?.launchedByMessageID, "msg_launch_default");

      // Verify the models passed to ctx.session.create in order.
      assert.deepEqual(
        harness.createdSessions.map((s) => s.model),
        [
          { providerID: "custom", id: "model-x", variant: "high" },
          { providerID: "google", id: "gemini-fast" },
          { providerID: "anthropic", id: "claude-standard", variant: "medium" },
          { providerID: "openai", id: "gpt-default" },
        ],
      );

      // Update tiers via updateProject RPC (clearing standard with "") and verify fallback to threadModel.
      await harness.callRpc("updateProject", {
        projectID: "proj_tiers",
        modelTiers: { standard: "" },
      });
      const resClearedTier = await harness.callTool(
        "project_spawn_thread",
        {
          title: "Cleared tier",
          prompt: "Run cleared standard",
          tier: "standard",
        },
        { sessionID: "ses_coord_tiers", messageID: "msg_launch_cleared" },
      );
      const clearedJson: unknown = JSON.parse(readToolContent(resClearedTier));
      assert.equal(Reflect.get(Object(clearedJson), "model"), "openai/gpt-default");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("3. getProjectUsage suma tokens y coste USD de coordinador + hilos y tolera sesiones ausentes", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-usage-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(makeProject({ id: "proj_u", coordinatorSessionID: "ses_coord_u" }));
    await store.saveThread(
      makeThread({
        id: "thr_live",
        projectID: "proj_u",
        sessionID: "ses_live_u",
        title: "Live Thread",
        model: "anthropic/claude-sonnet-4",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_cached",
        projectID: "proj_u",
        sessionID: "ses_missing_with_cache",
        title: "Missing With Cached Usage",
        model: "openai/gpt-5",
        usage: { inputTokens: 300, outputTokens: 120, costUsd: 0.045 },
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_gone",
        projectID: "proj_u",
        sessionID: "ses_missing_no_cache",
        title: "Missing Without Cache",
      }),
    );

    const harness = createV04MockHarness("C:\\Repos\\Alpha");
    harness.sessions.set("ses_coord_u", makeSessionInfo("ses_coord_u", "C:\\Repos\\Alpha"));
    harness.sessions.set("ses_live_u", makeSessionInfo("ses_live_u", "C:\\Repos\\Alpha"));

    harness.contextBySession.set("ses_coord_u", [
      { id: "u0", type: "user", text: "Plan", time: { created: 10 } },
      {
        id: "a0",
        type: "assistant",
        agent: "project-coordinator",
        model: { providerID: "anthropic", id: "claude-sonnet-4" },
        time: { created: 11 },
        tokens: { input: 1000, output: 250, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0.12,
        content: [{ type: "text", text: "Coordinando" }],
      },
      {
        id: "a1",
        type: "assistant",
        agent: "project-coordinator",
        model: { providerID: "anthropic", id: "claude-sonnet-4" },
        time: { created: 12 },
        tokens: { input: 500, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0.08,
        content: [{ type: "text", text: "Listo" }],
      },
    ]);

    harness.contextBySession.set("ses_live_u", [
      {
        id: "a2",
        type: "assistant",
        agent: "project-worker",
        model: { providerID: "anthropic", id: "claude-sonnet-4" },
        time: { created: 20 },
        tokens: { input: 2000, output: 400, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0.25,
        content: [{ type: "text", text: "Hecho" }],
      },
    ]);

    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const usage = await harness.callRpc("getProjectUsage", { projectID: "proj_u" });
      assert.ok(typeof usage === "object" && usage !== null);
      assert.equal(Reflect.get(usage, "projectID"), "proj_u");
      assert.deepEqual(Reflect.get(usage, "coordinator"), {
        inputTokens: 1500,
        outputTokens: 350,
        costUsd: 0.2,
      });
      // Total: coord (1500/350/0.20) + live (2000/400/0.25) + cached (300/120/0.045) + gone (0/0/0)
      assert.equal(Reflect.get(usage, "totalInputTokens"), 3800);
      assert.equal(Reflect.get(usage, "totalOutputTokens"), 870);
      assert.ok(Math.abs(Number(Reflect.get(usage, "totalCostUsd")) - 0.495) < 1e-9);

      const threadRows = Reflect.get(usage, "threads");
      assert.ok(Array.isArray(threadRows));
      assert.equal(threadRows.length, 3);

      // Coordinator session missing is also tolerated without throwing.
      harness.sessions.delete("ses_coord_u");
      const usageNoCoord = await harness.callRpc("getProjectUsage", { projectID: "proj_u" });
      assert.deepEqual(Reflect.get(Object(usageNoCoord), "coordinator"), {
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
      });
      assert.equal(Reflect.get(Object(usageNoCoord), "totalInputTokens"), 2300);

      const notFound = await harness.callRpc("getProjectUsage", { projectID: "proj_unknown" });
      assert.equal(Reflect.get(Object(notFound), "type"), "not_found");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("4. project_ask_decision crea formulario estructurado vía ctx.session.form.create y maneja errores", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-form-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(makeProject({ id: "proj_f", coordinatorSessionID: "ses_coord_f" }));
    await store.saveThread(
      makeThread({ id: "thr_f", projectID: "proj_f", sessionID: "ses_worker_f" }),
    );

    const harness = createV04MockHarness("C:\\Repos\\Alpha", { enableFormCreate: true });
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      const result = await harness.callTool(
        "project_ask_decision",
        {
          title: "Elegir estrategia",
          question: "¿Qué almacenamiento usamos?",
          options: [
            "SQLite",
            { value: "json", label: "JSON atómico", description: "Sin dependencias nativas" },
          ],
        },
        { sessionID: "ses_worker_f" },
      );
      const parsed: unknown = JSON.parse(readToolContent(result));
      assert.equal(Reflect.get(Object(parsed), "formID"), "form_1");
      assert.equal(Reflect.get(Object(parsed), "title"), "Elegir estrategia");
      assert.equal(Reflect.get(Object(parsed), "question"), "¿Qué almacenamiento usamos?");

      assert.equal(harness.createdForms.length, 1);
      const sentForm = harness.createdForms[0];
      assert.equal(sentForm.sessionID, "ses_worker_f");
      assert.equal(sentForm.title, "Elegir estrategia");
      assert.deepEqual(sentForm.metadata, { source: "opencode-projects", kind: "decision" });
      assert.deepEqual(sentForm.fields, [
        {
          key: "decision",
          title: "¿Qué almacenamiento usamos?",
          required: true,
          type: "string",
          options: [
            { value: "SQLite", label: "SQLite" },
            { value: "json", label: "JSON atómico", description: "Sin dependencias nativas" },
          ],
          custom: true,
        },
      ]);

      assert.equal(
        harness.rpcEvents.some(
          (evt) =>
            evt.name === "updated" &&
            Reflect.get(Object(evt.payload), "reason") === "form_created" &&
            Reflect.get(Object(evt.payload), "threadID") === "thr_f",
        ),
        true,
      );

      // Invalid input check.
      const invalidRes = await harness.callTool(
        "project_ask_decision",
        { title: "Vacío", question: "Pregunta", options: [] },
        { sessionID: "ses_worker_f" },
      );
      assert.match(readToolContent(invalidRes), /at least one option/i);
    } finally {
      harness.closeEvents();
      await dispose();
    }

    // Unsupported host (form.create missing).
    const unsupportedHarness = createV04MockHarness("C:\\Repos\\Alpha", { enableFormCreate: false });
    const disposeUnsupported = await setupProjectsPlugin(unsupportedHarness.ctx, store);
    try {
      const unsupportedRes = await unsupportedHarness.callTool(
        "project_ask_decision",
        { title: "T", question: "Q", options: ["A"] },
        { sessionID: "ses_coord_f" },
      );
      assert.match(readToolContent(unsupportedRes), /not supported/i);
    } finally {
      unsupportedHarness.closeEvents();
      await disposeUnsupported();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("5. project_message_project envía mensaje sintético si ambos permiten y bloquea si alguno tiene allowCrossProjectMessaging=false", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-cross-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(
      makeProject({
        id: "proj_src",
        name: "Frontend",
        coordinatorSessionID: "ses_coord_src",
      }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_dst",
        name: "Backend API",
        coordinatorSessionID: "ses_coord_dst",
        allowCrossProjectMessaging: true,
      }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_blocked",
        name: "Secrets Vault",
        coordinatorSessionID: "ses_coord_blocked",
        allowCrossProjectMessaging: false,
      }),
    );

    const harness = createV04MockHarness("C:\\Repos\\Alpha");
    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      // First message for a pair stays pending until the user approves it.
      const pendingRes = await harness.callTool(
        "project_message_project",
        {
          targetProjectNameOrID: "backend api",
          message: "Necesitamos el nuevo endpoint /v2/usage",
        },
        { sessionID: "ses_coord_src" },
      );
      assert.match(readToolContent(pendingRes), /await|pendiente|aprobaci/i);
      assert.equal(harness.synthetics.length, 0);
      const sourceAfterRequest = await store.getProject("proj_src");
      const pendingApprovals = sourceAfterRequest?.pendingCrossProjectApprovals ?? [];
      assert.equal(pendingApprovals.length, 1);
      const pendingApproval = pendingApprovals[0];
      assert.ok(pendingApproval);
      assert.equal(pendingApproval.id.startsWith("xreq_"), true);
      assert.equal(pendingApproval.kind, "message");
      assert.equal(pendingApproval.targetProjectID, "proj_dst");
      assert.match(pendingApproval.message ?? "", /Necesitamos el nuevo endpoint \/v2\/usage/);

      // "Permitir una vez" delivers the pending message without persisting the pair.
      const decidedOnce = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: pendingApproval.id,
        decision: "once",
      });
      assert.equal(Reflect.get(Object(decidedOnce), "resolved"), true);
      assert.equal(Reflect.get(Object(decidedOnce), "delivered"), true);
      assert.equal(harness.synthetics.length, 1);
      assert.equal(harness.synthetics[0].sessionID, "ses_coord_dst");
      assert.match(harness.synthetics[0].text, /Necesitamos el nuevo endpoint \/v2\/usage/);
      assert.equal(harness.synthetics[0].resume, true);
      assert.deepEqual(harness.synthetics[0].metadata, {
        source: "opencode-projects",
        kind: "cross_project_message",
        fromProjectID: "proj_src",
        fromProjectName: "Frontend",
        toProjectID: "proj_dst",
        fromSessionID: "ses_coord_src",
      });
      assert.equal(
        harness.rpcEvents.some(
          (evt) =>
            evt.name === "updated" &&
            Reflect.get(Object(evt.payload), "projectID") === "proj_dst" &&
            Reflect.get(Object(evt.payload), "reason") === "cross_project_message",
        ),
        true,
      );
      const sourceAfterDecision = await store.getProject("proj_src");
      assert.equal((sourceAfterDecision?.pendingCrossProjectApprovals ?? []).length, 0);
      assert.equal((sourceAfterDecision?.crossProjectAllowList ?? []).length, 0);

      // Blocked when target has allowCrossProjectMessaging=false.
      const blockedTargetRes = await harness.callTool(
        "project_message_project",
        {
          targetProjectNameOrID: "proj_blocked",
          message: "Hola",
        },
        { sessionID: "ses_coord_src" },
      );
      assert.match(readToolContent(blockedTargetRes), /cross-project messaging disabled/i);
      assert.equal(harness.synthetics.length, 1);

      // Blocked when source has allowCrossProjectMessaging=false (updated via RPC).
      await harness.callRpc("updateProject", {
        projectID: "proj_src",
        allowCrossProjectMessaging: false,
      });
      const blockedSourceRes = await harness.callTool(
        "project_message_project",
        {
          targetProjectNameOrID: "proj_dst",
          message: "Otro mensaje",
        },
        { sessionID: "ses_coord_src" },
      );
      assert.match(readToolContent(blockedSourceRes), /cross-project messaging disabled/i);
      assert.equal(harness.synthetics.length, 1);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("6. listAutomations / createAutomation / deleteAutomation en modo activo, error y no soportado", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-auto-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(makeProject({ id: "proj_a", coordinatorSessionID: "ses_coord_a" }));

    // Mode 1: active automations API.
    const activeHarness = createV04MockHarness("C:\\Repos\\Alpha", { automationMode: "active" });
    // Pre-seed an unrelated automation from another project to verify filtering.
    activeHarness.automationsStore.set("auto_other", {
      id: "auto_other",
      name: "Other project task",
      projectID: "proj_sys",
      sessionID: "ses_other",
      directory: "C:\\Repos\\Other",
      trigger: { type: "cron", cron: "0 8 * * *" },
      tz: "UTC",
      action: { type: "prompt", prompt: "Ignore me", to: { session: "ses_other" } },
      status: "active",
      runCount: 0,
      state: { projectID: "proj_other" },
      time: { created: 100, updated: 100 },
    });

    const disposeActive = await setupProjectsPlugin(activeHarness.ctx, store);
    try {
      const createdRes = await activeHarness.callRpc("createAutomation", {
        projectID: "proj_a",
        name: "Daily Standup",
        prompt: "Resume el estado del proyecto",
        schedule: "every 30m",
      });
      const createdAuto = Reflect.get(Object(createdRes), "automation");
      assert.ok(typeof createdAuto === "object" && createdAuto !== null);
      const createdID = String(Reflect.get(createdAuto, "id"));
      assert.equal(Reflect.get(createdAuto, "name"), "Daily Standup");
      assert.equal(Reflect.get(createdAuto, "schedule"), "30m");
      assert.equal(Reflect.get(createdAuto, "prompt"), "Resume el estado del proyecto");
      assert.equal(Reflect.get(createdAuto, "enabled"), true);

      assert.equal(activeHarness.automationCreateCalls.length, 1);
      assert.deepEqual(activeHarness.automationCreateCalls[0].trigger, { type: "every", every: "30m" });
      assert.deepEqual(activeHarness.automationCreateCalls[0].state, {
        source: "opencode-projects",
        projectID: "proj_a",
      });

      const listRes = await activeHarness.callRpc("listAutomations", { projectID: "proj_a" });
      assert.equal(Reflect.get(Object(listRes), "supported"), true);
      const listed = Reflect.get(Object(listRes), "automations");
      assert.ok(Array.isArray(listed));
      assert.equal(listed.length, 1);
      assert.equal(Reflect.get(Object(listed[0]), "id"), createdID);

      const delRes = await activeHarness.callRpc("deleteAutomation", {
        projectID: "proj_a",
        automationID: createdID,
      });
      assert.deepEqual(delRes, { deleted: true });
      assert.deepEqual(activeHarness.automationDeleteCalls, [createdID]);

      const listAfterDel = await activeHarness.callRpc("listAutomations", { projectID: "proj_a" });
      assert.deepEqual(listAfterDel, { automations: [], supported: true });
    } finally {
      activeHarness.closeEvents();
      await disposeActive();
    }

    // Mode 2: unsupported (ctx.experimental.automation missing).
    const unsupportedHarness = createV04MockHarness("C:\\Repos\\Alpha", {
      automationMode: "unsupported",
    });
    const disposeUnsupported = await setupProjectsPlugin(unsupportedHarness.ctx, store);
    try {
      const listRes = await unsupportedHarness.callRpc("listAutomations", { projectID: "proj_a" });
      assert.deepEqual(listRes, { automations: [], supported: false });

      const createErr = await unsupportedHarness.callRpc("createAutomation", {
        projectID: "proj_a",
        name: "Task",
        prompt: "Do",
        schedule: "1h",
      });
      assert.equal(Reflect.get(Object(createErr), "type"), "unavailable");

      const delRes = await unsupportedHarness.callRpc("deleteAutomation", {
        projectID: "proj_a",
        automationID: "auto_1",
      });
      assert.deepEqual(delRes, { deleted: false });
    } finally {
      unsupportedHarness.closeEvents();
      await disposeUnsupported();
    }

    // Mode 3: automation API throws errors.
    const errorHarness = createV04MockHarness("C:\\Repos\\Alpha", { automationMode: "error" });
    const disposeError = await setupProjectsPlugin(errorHarness.ctx, store);
    try {
      const listErr = await errorHarness.callRpc("listAutomations", { projectID: "proj_a" });
      assert.deepEqual(listErr, { automations: [], supported: false });

      const createErr = await errorHarness.callRpc("createAutomation", {
        projectID: "proj_a",
        name: "Task",
        prompt: "Do",
        schedule: "0 9 * * 1-5",
      });
      assert.equal(Reflect.get(Object(createErr), "type"), "unavailable");

      const delErr = await errorHarness.callRpc("deleteAutomation", {
        projectID: "proj_a",
        automationID: "auto_1",
      });
      assert.deepEqual(delErr, { deleted: false });
    } finally {
      errorHarness.closeEvents();
      await disposeError();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("7. Comandos /btw y /fork crean hilos nuevos en el proyecto actual y validan edge cases", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-cmds-"));
  const statePath = path.join(dir, "state.json");
  const store = new ProjectStore(statePath);
  try {
    await store.saveProject(
      makeProject({
        id: "proj_cmd",
        name: "Gamma",
        coordinatorSessionID: "ses_coord_cmd",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_src_cmd",
        projectID: "proj_cmd",
        sessionID: "ses_worker_cmd",
        title: "Investigar cache",
        goal: "Analizar invalidación de cache",
        lastReportedSummary: "Detectado race condition en flush()",
        model: "anthropic/claude-sonnet-4#high",
        status: "idle",
      }),
    );

    const harness = createV04MockHarness("C:\\Repos\\Alpha");
    harness.sessions.set("ses_coord_cmd", makeSessionInfo("ses_coord_cmd", "C:\\Repos\\Alpha"));
    harness.sessions.set("ses_worker_cmd", makeSessionInfo("ses_worker_cmd", "C:\\Repos\\Alpha"));
    harness.contextBySession.set("ses_worker_cmd", [
      { id: "u1", type: "user", text: "Revisa flush()", time: { created: 10 } },
      {
        id: "a1",
        type: "assistant",
        agent: "project-worker",
        model: { providerID: "anthropic", id: "claude-sonnet-4", variant: "high" },
        time: { created: 11 },
        content: [{ type: "text", text: "Encontré un lock faltante en flush()." }],
      },
    ]);

    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      // /btw outside project sends synthetic notice and creates no thread.
      await harness.callCommand("btw", "ses_outside", "/btw algo");
      assert.equal(harness.synthetics.length, 1);
      assert.match(harness.synthetics[0].text, /does not belong/i);
      assert.equal((await store.listThreads("proj_cmd")).length, 1);

      // /btw with empty text sends usage notice and creates no thread.
      await harness.callCommand("btw", "ses_coord_cmd", "/btw   ");
      assert.equal(harness.synthetics.length, 2);
      assert.match(harness.synthetics[1].text, /Usage: \/btw/i);
      assert.equal((await store.listThreads("proj_cmd")).length, 1);

      // /btw with valid prompt creates a new thread in current project.
      await harness.callCommand("btw", "ses_coord_cmd", "/btw revisa cobertura de tests");
      const threadsAfterBtw = await store.listThreads("proj_cmd");
      assert.equal(threadsAfterBtw.length, 2);
      const btwThread = threadsAfterBtw.find((t) => t.id !== "thr_src_cmd");
      assert.ok(btwThread);
      assert.equal(btwThread.title, "revisa cobertura de tests");
      assert.equal(btwThread.goal, "revisa cobertura de tests");
      assert.equal(btwThread.status, "working");

      // /fork from worker thread carries source goal, summary, recent messages, model and extra instruction.
      await harness.callCommand("fork", "ses_worker_cmd", "/fork probar mutex async");
      const threadsAfterFork = await store.listThreads("proj_cmd");
      assert.equal(threadsAfterFork.length, 3);
      const forkedThread = threadsAfterFork.find(
        (t) => t.id !== "thr_src_cmd" && t.id !== btwThread.id,
      );
      assert.ok(forkedThread);
      assert.equal(forkedThread.title, "Fork: probar mutex async");
      assert.equal(forkedThread.model, "anthropic/claude-sonnet-4#high");
      assert.match(forkedThread.goal, /Forked from thread "Investigar cache"/);
      assert.match(forkedThread.goal, /Analizar invalidación de cache/);
      assert.match(forkedThread.goal, /Detectado race condition en flush\(\)/);
      assert.match(forkedThread.goal, /Encontré un lock faltante en flush\(\)\./);
      assert.match(forkedThread.goal, /probar mutex async/);

      // /fork from coordinator without extra instruction uses project name for title.
      await harness.callCommand("fork", "ses_coord_cmd", "/fork");
      const threadsAfterCoordFork = await store.listThreads("proj_cmd");
      assert.equal(threadsAfterCoordFork.length, 4);
      const coordFork = threadsAfterCoordFork.find((t) => t.title === "Fork: Gamma");
      assert.ok(coordFork);
      assert.match(coordFork.goal, /Forked from coordinator session of project "Gamma"/);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
