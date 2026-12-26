import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import { setupProjectsPlugin, type ProjectsPluginContext, type ProjectsPluginOptions } from "./index.ts";
import {
  buildArchivedWorkingThreadPatch,
  buildRateLimitWaitingPatch,
  isAutoContinueAfterLimitEnabled,
  parseProjectNotificationSetting,
  resolveProjectNotificationSetting,
  shouldNotifyForProject,
} from "./lifecycle.ts";
import { prop, readBool, readNumber, readString } from "./server-helpers.ts";
import { ProjectStore } from "./store.ts";
import type { ProjectRecord, ThreadRecord } from "./types.ts";

type SessionInfo = Awaited<ReturnType<Plugin.Context["session"]["get"]>>;
type AutomationInfoItem = Awaited<
  ReturnType<Plugin.Context["experimental"]["automation"]["list"]>
>[number];

interface MockEvent {
  readonly type: string;
  readonly sessionID?: string;
}

interface SyntheticRecord {
  readonly sessionID: string;
  readonly description?: string | null;
  readonly text: string;
  readonly metadata?: Record<string, unknown>;
}

interface SessionCreateRecord {
  readonly title?: string;
  readonly agent?: string;
  readonly directory?: string;
  readonly metadata?: Record<string, unknown>;
}

interface AutomationCreateRecord {
  readonly name: string;
  readonly sessionID?: string;
  readonly directory?: string;
  readonly prompt: string;
  readonly targetSession?: string;
}

function makeSessionInfo(id: string, directory: string): SessionInfo {
  return {
    id,
    projectID: "proj_sys",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1000, updated: 1000 },
    location: { directory },
    metadata: { source: "opencode-projects" },
  };
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "proj_1",
    name: "Alpha",
    goal: "Construir v0.11",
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
    goal: "Implementar v0.11",
    status: "working",
    subtitle: "Iniciando",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeAutomationInfo(input: {
  id: string;
  name: string;
  projectID: string;
  sessionID: string;
  directory: string;
  prompt: string;
}): AutomationInfoItem {
  return {
    id: input.id,
    name: input.name,
    projectID: input.projectID,
    sessionID: input.sessionID,
    directory: input.directory,
    trigger: { type: "every", every: "1h" },
    tz: "UTC",
    action: {
      type: "prompt",
      prompt: input.prompt,
      to: { session: input.sessionID },
    },
    status: "active",
    runCount: 0,
    time: { created: 1, updated: 1 },
    state: { source: "opencode-projects", projectID: input.projectID },
  };
}

function createLifecycleHarness(directory: string, nowValue: number = 1_798_000_000_000) {
  const sessions = new Map<string, SessionInfo>();
  const synthetics: SyntheticRecord[] = [];
  const prompts: Array<{ sessionID: string; text: string }> = [];
  const interrupts: Array<{ sessionID: string; resume?: boolean }> = [];
  const sessionCreates: SessionCreateRecord[] = [];
  const switchedModels: Array<{ sessionID: string; model: { providerID: string; id: string; variant?: string } }> = [];
  const rpcEvents: Array<{ name: string; payload: unknown }> = [];
  const rpcHandlers = new Map<
    string,
    (input: unknown, context: { signal: AbortSignal; error: (type: string, message: string, data?: unknown) => unknown }) => Promise<unknown>
  >();
  const automations: AutomationInfoItem[] = [];
  const createdAutomations: AutomationCreateRecord[] = [];
  const deletedAutomationIDs: string[] = [];
  const eventQueue: MockEvent[] = [];
  let contextHook: ((event: unknown) => Promise<void>) | undefined;
  let retryHook: ((event: unknown) => Promise<void>) | undefined;
  let waitingResolve: (() => void) | undefined;
  let closed = false;
  let nextCreatedSession = 1;
  let nextAutomationID = 1;
  let currentNow = nowValue;

  sessions.set("ses_coord_1", makeSessionInfo("ses_coord_1", directory));

  const pushEvent = (event: MockEvent): void => {
    eventQueue.push(event);
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = undefined;
      resolve();
    }
  };

  const rpcRegister: ProjectsPluginContext["rpc"]["register"] = async (_def, handlers) => {
    for (const [key, value] of Object.entries(handlers)) {
      rpcHandlers.set(
        key,
        (input, context) => Promise.resolve(Reflect.apply(value, undefined, [input, context])),
      );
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
        const id = `ses_created_${nextCreatedSession}`;
        nextCreatedSession += 1;
        const targetDirectory = input?.location?.directory ?? directory;
        sessionCreates.push({
          title: input?.title ?? undefined,
          agent: input?.agent ?? undefined,
          directory: targetDirectory,
          metadata: input?.metadata ?? undefined,
        });
        const info = makeSessionInfo(id, targetDirectory);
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
      switchModel: async (input) => {
        const modelRef = input.model;
        switchedModels.push({
          sessionID: input.sessionID,
          model: {
            providerID: modelRef.providerID,
            id: modelRef.id,
            ...(modelRef.variant !== undefined ? { variant: modelRef.variant } : {}),
          },
        });
      },
      prompt: async (input) => {
        prompts.push({ sessionID: input.sessionID, text: input.text });
        return {
          id: "msg_user_1",
          sessionID: input.sessionID,
          time: { created: 1000 },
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
      interrupt: async (input) => {
        interrupts.push({ sessionID: input.sessionID, resume: input.resume });
        return { interrupted: true };
      },
      update: async () => undefined,
      context: async () => [],
      hook: async (name, handler) => {
        if (name === "context") {
          contextHook = async (event) => {
            await Reflect.apply(handler, undefined, [event]);
          };
        }
        if (name === "retry") {
          retryHook = async (event) => {
            await Reflect.apply(handler, undefined, [event]);
          };
        }
        return { dispose: async () => undefined };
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
          put: async () => undefined,
          remove: async () => undefined,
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
    experimental: {
      automation: {
        list: async (input) =>
          automations.filter((item) => !input?.directory || item.directory === input.directory),
        create: async (input) => {
          const projectID = readString(input.state, "projectID") ?? "proj_unknown";
          const id = `auto_created_${nextAutomationID}`;
          nextAutomationID += 1;
          const created = makeAutomationInfo({
            id,
            name: input.name,
            projectID,
            sessionID: input.sessionID ?? "",
            directory: input.directory ?? directory,
            prompt: input.action.type === "prompt" ? input.action.prompt : "",
          });
          automations.push(created);
          createdAutomations.push({
            name: input.name,
            sessionID: input.sessionID,
            directory: input.directory,
            prompt: created.action.type === "prompt" ? created.action.prompt : "",
            targetSession:
              input.action.type === "prompt" && input.action.to && "session" in input.action.to
                ? input.action.to.session
                : undefined,
          });
          return created;
        },
        delete: async (input) => {
          deletedAutomationIDs.push(input.automationID);
          const idx = automations.findIndex((item) => item.id === input.automationID);
          if (idx !== -1) automations.splice(idx, 1);
        },
      },
    },
  };

  const callRpc = async (method: string, input: unknown): Promise<unknown> => {
    const handler = rpcHandlers.get(method);
    if (!handler) throw new Error(`RPC handler "${method}" must be registered`);
    const controller = new AbortController();
    return handler(input, {
      signal: controller.signal,
      error: (type, message, data) => ({ __rpcError: true, type, message, data }),
    });
  };

  const triggerContextHook = async (sessionID: string): Promise<string> => {
    if (!contextHook) throw new Error("context hook must be registered");
    const system: Array<{ type: string; text: string }> = [];
    await contextHook({ sessionID, system });
    return system.map((part) => part.text).join("\n");
  };

  const triggerRetryHook = async (input: {
    sessionID: string;
    status?: number;
    message?: string;
    delayMs?: number;
  }): Promise<{ retry: boolean; delay?: number }> => {
    if (!retryHook) throw new Error("retry hook must be registered");
    const event = {
      sessionID: input.sessionID,
      error: {
        type: "rate_limit",
        message: input.message ?? "429 Too Many Requests",
        status: input.status ?? 429,
      },
      attempt: 1,
      decision: { retry: true, delay: input.delayMs ?? 30_000 },
    };
    await retryHook(event);
    return event.decision;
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
    prompts,
    interrupts,
    sessionCreates,
    switchedModels,
    rpcEvents,
    automations,
    createdAutomations,
    deletedAutomationIDs,
    pushEvent,
    callRpc,
    triggerContextHook,
    triggerRetryHook,
    closeEvents,
    now: () => currentNow,
    setNow: (value: number) => {
      currentNow = value;
    },
  };
}

const FAST_INTERVALS: ProjectsPluginOptions = {
  snoozeCheckIntervalMs: 3_600_000,
  prWatcherIntervalMs: 3_600_000,
  autoResolveIntervalMs: 3_600_000,
  notificationBatchWindowMs: 0,
};

async function withTempDir(prefix: string, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test("v0.11 lifecycle: pure helpers for notifications, limits and archive patches", () => {
  assert.equal(resolveProjectNotificationSetting(undefined), "important");
  assert.equal(resolveProjectNotificationSetting("off"), "off");
  assert.equal(parseProjectNotificationSetting("all"), "all");
  assert.equal(parseProjectNotificationSetting(" important "), "important");
  assert.equal(parseProjectNotificationSetting("off"), "off");
  assert.equal(parseProjectNotificationSetting("silent"), undefined);
  assert.equal(parseProjectNotificationSetting(undefined), undefined);

  assert.equal(shouldNotifyForProject(undefined, "needs_attention"), true);
  assert.equal(shouldNotifyForProject(undefined, "coordinator"), true);
  assert.equal(shouldNotifyForProject(undefined, "turn_finished"), false);
  assert.equal(shouldNotifyForProject("important", "needs_attention"), true);
  assert.equal(shouldNotifyForProject("important", "turn_finished"), false);
  assert.equal(shouldNotifyForProject("all", "turn_finished"), true);
  assert.equal(shouldNotifyForProject("all", "needs_attention"), true);
  assert.equal(shouldNotifyForProject("off", "needs_attention"), false);
  assert.equal(shouldNotifyForProject("off", "coordinator"), false);
  assert.equal(shouldNotifyForProject("off", "turn_finished"), false);

  assert.equal(isAutoContinueAfterLimitEnabled({}), true);
  assert.equal(isAutoContinueAfterLimitEnabled({ autoContinueAfterLimit: true }), true);
  assert.equal(isAutoContinueAfterLimitEnabled({ autoContinueAfterLimit: false }), false);

  const working = makeThread();
  const archivedPatch = buildArchivedWorkingThreadPatch(working, 9000);
  assert.ok(archivedPatch);
  assert.equal(archivedPatch.status, "resolved");
  assert.equal(archivedPatch.subtitle, "Archivado");
  assert.equal(archivedPatch.updatedAt, 9000);
  assert.equal(buildArchivedWorkingThreadPatch(makeThread({ status: "idle" }), 9000), undefined);

  const limitedPatch = buildRateLimitWaitingPatch(working, 9000, 120000);
  assert.ok(limitedPatch);
  assert.equal(limitedPatch.status, "waiting_on_you");
  assert.equal(limitedPatch.waitingReason, "Límite de uso alcanzado");
  assert.equal(limitedPatch.subtitle, "Límite de uso alcanzado");
  assert.equal(limitedPatch.rateLimitedUntil, 120000);
  assert.equal(buildRateLimitWaitingPatch(makeThread({ status: "idle" }), 9000, 120000), undefined);
});

test("v0.11 lifecycle: archiveProject interrupts working threads, suspends automations and hides from overview/context", async () => {
  await withTempDir("opencode-projects-v011-archive-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(
      makeProject({
        id: "proj_1",
        name: "Alpha",
        directory: dir,
        coordinatorSessionID: "ses_coord_1",
        memory: [{ key: "k", content: "v", updatedAt: 1000 }],
        artifacts: [{ id: "art_1", title: "Plan", path: "PLAN.md", summary: "s", createdAt: 1000, updatedAt: 1000 }],
      }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_2",
        name: "Beta",
        directory: dir,
        coordinatorSessionID: "ses_coord_2",
      }),
    );
    await store.saveThread(makeThread({ id: "thr_work", sessionID: "ses_worker_1", directory: dir }));
    await store.saveThread(
      makeThread({
        id: "thr_idle",
        sessionID: "ses_worker_2",
        status: "idle",
        subtitle: "Listo",
        directory: dir,
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_queued",
        sessionID: "",
        status: "queued",
        subtitle: "En cola",
        directory: dir,
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_other",
        projectID: "proj_2",
        sessionID: "ses_worker_3",
        status: "waiting_on_you",
        title: "Beta worker",
        directory: dir,
      }),
    );

    const harness = createLifecycleHarness(dir, 5000);
    harness.sessions.set("ses_coord_2", makeSessionInfo("ses_coord_2", dir));
    harness.sessions.set("ses_worker_1", makeSessionInfo("ses_worker_1", dir));
    harness.automations.push(
      makeAutomationInfo({
        id: "auto_alpha",
        name: "Alpha diaria",
        projectID: "proj_1",
        sessionID: "ses_coord_1",
        directory: dir,
        prompt: "Resumen diario",
      }),
    );
    harness.automations.push(
      makeAutomationInfo({
        id: "auto_beta",
        name: "Beta diaria",
        projectID: "proj_2",
        sessionID: "ses_coord_2",
        directory: dir,
        prompt: "Resumen Beta",
      }),
    );
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      ...FAST_INTERVALS,
      now: harness.now,
    });
    try {
      assert.match(await harness.triggerContextHook("ses_coord_1"), /# Project: Alpha/);

      const result = await harness.callRpc("archiveProject", { projectID: "proj_1" });
      const snapshot = prop(result, "snapshot");
      const project = prop(snapshot, "project");
      assert.equal(readBool(project, "archived"), true);
      assert.equal(readNumber(project, "archivedAt"), harness.now());
      const threads = prop(snapshot, "threads");
      assert.ok(Array.isArray(threads));
      const workThread = threads.find((item) => readString(item, "id") === "thr_work");
      const idleThread = threads.find((item) => readString(item, "id") === "thr_idle");
      const queuedThread = threads.find((item) => readString(item, "id") === "thr_queued");
      assert.equal(readString(workThread, "status"), "resolved");
      assert.equal(readString(workThread, "subtitle"), "Archivado");
      assert.equal(readString(idleThread, "status"), "idle");
      assert.equal(readString(queuedThread, "status"), "queued");
      assert.deepEqual(harness.interrupts, [{ sessionID: "ses_worker_1", resume: false }]);

      // Automations belonging to the archived project are suspended; others stay intact.
      assert.deepEqual(harness.deletedAutomationIDs, ["auto_alpha"]);
      assert.deepEqual(
        harness.automations.map((item) => item.id),
        ["auto_beta"],
      );
      const storedProject = await store.getProject("proj_1");
      assert.ok(storedProject);
      assert.equal(storedProject.suspendedAutomations?.length, 1);
      assert.equal(storedProject.suspendedAutomations?.[0]?.name, "Alpha diaria");
      assert.equal(storedProject.memory.length, 1);
      assert.equal(storedProject.artifacts.length, 1);
      assert.ok(
        harness.rpcEvents.some(
          (event) => event.name === "updated" && readString(event.payload, "reason") === "project_archived",
        ),
      );

      // Sidebar summary still lists the project as archived.
      const listed = await harness.callRpc("listProjects", {});
      const projects = prop(listed, "projects");
      assert.ok(Array.isArray(projects));
      const alphaSummary = projects.find((item) => readString(item, "id") === "proj_1");
      assert.equal(readBool(alphaSummary, "archived"), true);
      assert.equal(readNumber(alphaSummary, "archivedAt"), harness.now());

      // Mission Control excludes archived projects and their threads.
      const overview = await harness.callRpc("getWorkspaceOverview", {});
      assert.equal(readNumber(overview, "totalProjects"), 1);
      assert.equal(readNumber(overview, "totalWaiting"), 1);
      const overviewProjects = prop(overview, "projects");
      assert.ok(Array.isArray(overviewProjects));
      assert.deepEqual(
        overviewProjects.map((item) => readString(item, "id")),
        ["proj_2"],
      );
      const attention = prop(overview, "attentionThreads");
      assert.ok(Array.isArray(attention));
      assert.equal(attention.length, 1);
      assert.equal(readString(prop(attention[0], "thread"), "id"), "thr_other");

      // Archived project is excluded from coordinator context; active project still gets it.
      assert.equal(await harness.triggerContextHook("ses_coord_1"), "");
      assert.match(await harness.triggerContextHook("ses_coord_2"), /# Project: Beta/);

      // Archived project rejects new threads and automations, and sends no notifications.
      const spawn = await harness.callRpc("spawnThread", {
        projectID: "proj_1",
        title: "No",
        prompt: "No",
      });
      assert.equal(prop(spawn, "__rpcError"), true);
      assert.equal(prop(spawn, "type"), "not_found");
      const createAutomation = await harness.callRpc("createAutomation", {
        projectID: "proj_1",
        name: "Nueva",
        prompt: "x",
        schedule: "every 1h",
      });
      assert.equal(prop(createAutomation, "__rpcError"), true);
      assert.equal(prop(createAutomation, "type"), "unavailable");

      // Unarchive restores the project and recreates suspended automations.
      const unarchived = await harness.callRpc("unarchiveProject", { projectID: "proj_1" });
      const restoredProject = prop(prop(unarchived, "snapshot"), "project");
      assert.equal(readBool(restoredProject, "archived") ?? false, false);
      assert.equal(prop(restoredProject, "archivedAt"), undefined);
      assert.equal(prop(restoredProject, "suspendedAutomations"), undefined);
      assert.equal(harness.createdAutomations.length, 1);
      assert.equal(harness.createdAutomations[0]?.name, "Alpha diaria");
      assert.equal(harness.createdAutomations[0]?.targetSession, "ses_coord_1");
      assert.ok(
        harness.rpcEvents.some(
          (event) => event.name === "updated" && readString(event.payload, "reason") === "project_unarchived",
        ),
      );
      assert.match(await harness.triggerContextHook("ses_coord_1"), /# Project: Alpha/);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.11 lifecycle: restartCoordinator creates a fresh coordinator session and preserves data", async () => {
  await withTempDir("opencode-projects-v011-restart-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(
      makeProject({
        id: "proj_1",
        name: "Alpha",
        directory: dir,
        coordinatorSessionID: "ses_coord_1",
        coordinatorModel: { providerID: "google-ai-plan", modelID: "gemini-helium" },
        memory: [{ key: "k", content: "v", updatedAt: 1000 }],
        artifacts: [{ id: "art_1", title: "Plan", path: "PLAN.md", summary: "s", createdAt: 1000, updatedAt: 1000 }],
      }),
    );
    await store.saveThread(makeThread({ id: "thr_1", sessionID: "ses_worker_1", directory: dir }));
    const harness = createLifecycleHarness(dir);
    harness.sessions.set("ses_worker_1", makeSessionInfo("ses_worker_1", dir));
    harness.automations.push(
      makeAutomationInfo({
        id: "auto_alpha",
        name: "Alpha diaria",
        projectID: "proj_1",
        sessionID: "ses_coord_1",
        directory: dir,
        prompt: "Resumen diario",
      }),
    );
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      ...FAST_INTERVALS,
      now: harness.now,
    });
    try {
      const result = await harness.callRpc("restartCoordinator", { projectID: "proj_1" });
      const snapshot = prop(result, "snapshot");
      const project = prop(snapshot, "project");
      const newSessionID = readString(project, "coordinatorSessionID");
      assert.ok(newSessionID);
      assert.notEqual(newSessionID, "ses_coord_1");
      assert.equal(harness.sessionCreates.length, 1);
      assert.equal(harness.sessionCreates[0]?.agent, "project-coordinator");
      assert.equal(harness.sessionCreates[0]?.title, "Alpha");
      assert.equal(harness.sessionCreates[0]?.directory, dir);
      assert.equal(harness.sessionCreates[0]?.metadata?.role, "coordinator");
      assert.deepEqual(harness.switchedModels, [
        {
          sessionID: newSessionID,
          model: { providerID: "google-ai-plan", id: "gemini-helium" },
        },
      ]);

      const threads = prop(snapshot, "threads");
      assert.ok(Array.isArray(threads));
      assert.equal(threads.length, 1);
      assert.equal(readString(threads[0], "id"), "thr_1");
      const memory = prop(project, "memory");
      assert.ok(Array.isArray(memory));
      assert.equal(memory.length, 1);
      const artifacts = prop(project, "artifacts");
      assert.ok(Array.isArray(artifacts));
      assert.equal(artifacts.length, 1);

      // Automations now target the new coordinator session.
      assert.deepEqual(harness.deletedAutomationIDs, ["auto_alpha"]);
      assert.equal(harness.createdAutomations.length, 1);
      assert.equal(harness.createdAutomations[0]?.targetSession, newSessionID);
      assert.equal(harness.automations.length, 1);
      assert.equal(harness.automations[0]?.sessionID, newSessionID);

      // New coordinator session resolves to the project and receives its context silently.
      const bySession = await harness.callRpc("getProject", { sessionID: newSessionID });
      assert.equal(readString(prop(prop(bySession, "snapshot"), "project"), "id"), "proj_1");
      assert.match(await harness.triggerContextHook(newSessionID), /# Project: Alpha/);
      assert.equal(harness.prompts.length, 0);
      assert.equal(harness.synthetics.length, 0);
      assert.ok(
        harness.rpcEvents.some(
          (event) => event.name === "updated" && readString(event.payload, "reason") === "coordinator_restarted",
        ),
      );

      const missing = await harness.callRpc("restartCoordinator", { projectID: "proj_missing" });
      assert.equal(prop(missing, "__rpcError"), true);
      assert.equal(prop(missing, "type"), "not_found");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.11 lifecycle: autoContinueAfterLimit false leaves rate-limited thread waiting until user message", async () => {
  await withTempDir("opencode-projects-v011-limit-", async (dir) => {
    const nowValue = 1_798_000_000_000;
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject({ id: "proj_1", directory: dir, coordinatorSessionID: "ses_coord_1" }));
    await store.saveThread(
      makeThread({ id: "thr_auto", sessionID: "ses_worker_1", directory: dir }),
    );
    const harness = createLifecycleHarness(dir, nowValue);
    harness.sessions.set("ses_worker_1", makeSessionInfo("ses_worker_1", dir));
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      ...FAST_INTERVALS,
      now: harness.now,
    });
    try {
      // Default behaviour: thread stays working with rateLimitedUntil while host retries.
      const autoDecision = await harness.triggerRetryHook({ sessionID: "ses_worker_1", delayMs: 30_000 });
      assert.equal(autoDecision.retry, true);
      const autoThread = await store.getThread("thr_auto");
      assert.ok(autoThread);
      assert.equal(autoThread.status, "working");
      assert.equal(autoThread.rateLimitedUntil, nowValue + 30_000);

      // Persist settings via updateProject.
      const updated = await harness.callRpc("updateProject", {
        projectID: "proj_1",
        autoContinueAfterLimit: false,
        notifications: "off",
      });
      const updatedProject = prop(prop(updated, "snapshot"), "project");
      assert.equal(readBool(updatedProject, "autoContinueAfterLimit"), false);
      assert.equal(readString(updatedProject, "notifications"), "off");
      const listed = await harness.callRpc("listProjects", {});
      const projects = prop(listed, "projects");
      assert.ok(Array.isArray(projects));
      const summary = projects.find((item) => readString(item, "id") === "proj_1");
      assert.equal(readBool(summary, "autoContinueAfterLimit"), false);
      assert.equal(readString(summary, "notifications"), "off");

      await store.saveThread(
        makeThread({
          id: "thr_manual",
          sessionID: "ses_worker_2",
          title: "Manual worker",
          directory: dir,
        }),
      );
      harness.sessions.set("ses_worker_2", makeSessionInfo("ses_worker_2", dir));
      const syntheticsBefore = harness.synthetics.length;
      const manualDecision = await harness.triggerRetryHook({ sessionID: "ses_worker_2", delayMs: 45_000 });
      assert.equal(manualDecision.retry, false, "host retry must be cancelled while waiting for user");

      const manualThread = await store.getThread("thr_manual");
      assert.ok(manualThread);
      assert.equal(manualThread.status, "waiting_on_you");
      assert.equal(manualThread.waitingReason, "Límite de uso alcanzado");
      assert.equal(manualThread.subtitle, "Límite de uso alcanzado");
      assert.equal(manualThread.rateLimitedUntil, nowValue + 45_000);
      assert.equal(harness.synthetics.length, syntheticsBefore, "no coordinator resume while waiting for user");

      // Sending a user message clears the limit state and resumes the thread.
      const resumed = await harness.callRpc("sendToThread", {
        threadID: "thr_manual",
        message: "Continúa ahora",
      });
      const resumedThread = prop(resumed, "thread");
      assert.equal(readString(resumedThread, "status"), "working");
      assert.equal(prop(resumedThread, "waitingReason"), undefined);
      assert.equal(prop(resumedThread, "rateLimitedUntil"), undefined);
      assert.deepEqual(harness.prompts, [{ sessionID: "ses_worker_2", text: "Continúa ahora" }]);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.11 lifecycle: notifications setting updates per project and accepts all/important/off", async () => {
  await withTempDir("opencode-projects-v011-notify-setting-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject({ id: "proj_1", directory: dir }));
    const harness = createLifecycleHarness(dir);
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      ...FAST_INTERVALS,
      now: harness.now,
    });
    try {
      const initial = await store.getProject("proj_1");
      assert.ok(initial);
      assert.equal(initial.notifications, undefined);

      const allRes = await harness.callRpc("updateProject", { projectID: "proj_1", notifications: "all" });
      assert.equal(readString(prop(prop(allRes, "snapshot"), "project"), "notifications"), "all");

      const offRes = await harness.callRpc("updateProject", { projectID: "proj_1", notifications: "off" });
      assert.equal(readString(prop(prop(offRes, "snapshot"), "project"), "notifications"), "off");

      const invalidRes = await harness.callRpc("updateProject", { projectID: "proj_1", notifications: "bogus" });
      assert.equal(readString(prop(prop(invalidRes, "snapshot"), "project"), "notifications"), "off");

      const importantRes = await harness.callRpc("updateProject", {
        projectID: "proj_1",
        notifications: "important",
      });
      assert.equal(readString(prop(prop(importantRes, "snapshot"), "project"), "notifications"), "important");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.11 lifecycle: dispose waits for in-flight event handlers and ignores events after dispose", async () => {
  await withTempDir("opencode-projects-v011-dispose-", async (dir) => {
    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);
    await store.saveProject(makeProject({ id: "proj_1", directory: dir, coordinatorSessionID: "ses_coord_1" }));
    await store.saveThread(
      makeThread({
        id: "thr_blocked",
        projectID: "proj_1",
        sessionID: "ses_blocked",
        title: "Blocked worker",
        status: "working",
        directory: dir,
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_after",
        projectID: "proj_1",
        sessionID: "ses_after",
        title: "After worker",
        status: "working",
        directory: dir,
      }),
    );

    const originalMutateThread = store.mutateThread.bind(store);
    let enteredResolve: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let blockedOnce = false;
    store.mutateThread = async (threadID, updater) => {
      if (!blockedOnce && threadID === "thr_blocked") {
        blockedOnce = true;
        enteredResolve();
        await gate;
      }
      return originalMutateThread(threadID, updater);
    };

    const harness = createLifecycleHarness(dir);
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      ...FAST_INTERVALS,
      notificationBatchWindowMs: 0,
      now: harness.now,
    });

    // First event blocks inside its handler; second event is queued behind it.
    harness.pushEvent({ type: "permission.asked", sessionID: "ses_blocked" });
    await entered;
    harness.pushEvent({ type: "permission.asked", sessionID: "ses_after" });

    let disposeResolved = false;
    const disposePromise = dispose().then(() => {
      disposeResolved = true;
    });
    await delay(30);
    assert.equal(
      disposeResolved,
      false,
      "dispose must wait for the in-flight event handler before flushing",
    );
    releaseGate();
    await disposePromise;
    assert.equal(disposeResolved, true);

    // In-flight handler finished before dispose; its write is part of the final flush.
    const blockedThread = await store.getThread("thr_blocked");
    assert.ok(blockedThread);
    assert.equal(blockedThread.status, "waiting_on_you");

    const stateAfterDispose = await fs.readFile(statePath, "utf8");
    const entriesAfterDispose = await fs.readdir(dir);
    assert.deepEqual(
      entriesAfterDispose.filter((name) => name.endsWith(".tmp")),
      [],
    );

    // Events arriving after dispose are ignored and never touch the store.
    harness.pushEvent({ type: "permission.asked", sessionID: "ses_after" });
    await delay(80);
    const stateLater = await fs.readFile(statePath, "utf8");
    assert.equal(stateLater, stateAfterDispose, "state.json must not change after dispose");
    const entriesLater = await fs.readdir(dir);
    assert.deepEqual(
      entriesLater.filter((name) => name.endsWith(".tmp")),
      [],
      "no temp files may remain after dispose",
    );
    const afterThread = await store.getThread("thr_after");
    assert.ok(afterThread);
    assert.equal(afterThread.status, "working");
    harness.closeEvents();
  });
});
