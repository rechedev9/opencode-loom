import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import {
  extractPrUrlFromGhCommandOutput,
  extractPrUrlFromText,
  isGhPrDetectionCommand,
  readString,
} from "./server-helpers.ts";
import { setupProjectsPlugin, type ProjectsPluginContext } from "./index.ts";
import { ProjectStore } from "./store.ts";
import type { ProjectRecord, ThreadPrInfo, ThreadRecord } from "./types.ts";

type SessionInfo = Awaited<ReturnType<Plugin.Context["session"]["get"]>>;

interface MockEvent {
  readonly type: string;
  readonly sessionID?: string;
  readonly data?: Record<string, unknown>;
}

interface SyntheticRecord {
  readonly sessionID: string;
  readonly description?: string | null;
  readonly text: string;
  readonly metadata?: Record<string, unknown>;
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
    goal: "Construir v0.10",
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
    goal: "Implementar v0.10",
    status: "working",
    subtitle: "Iniciando",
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
    checkedAt: 5000,
    ...overrides,
  };
}

function createV010Harness(directory: string) {
  const sessions = new Map<string, SessionInfo>();
  const synthetics: SyntheticRecord[] = [];
  const rpcEvents: Array<{ name: string; payload: unknown }> = [];
  const toolHandlers = new Map<
    string,
    (input: unknown, context: Record<string, unknown>) => Promise<unknown>
  >();
  const eventQueue: MockEvent[] = [];
  let toolBeforeInvoker: ((event: Record<string, unknown>) => Promise<void>) | undefined;
  let toolAfterInvoker: ((event: Record<string, unknown>) => Promise<void>) | undefined;
  let onRpcEvent: ((name: string, payload: unknown) => Promise<void> | void) | undefined;
  let closed = false;
  let waitingResolve: (() => void) | undefined;

  sessions.set("ses_coord_1", makeSessionInfo("ses_coord_1", directory));

  const pushEvent = (event: MockEvent): void => {
    eventQueue.push(event);
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = undefined;
      resolve();
    }
  };

  const rpcRegister: ProjectsPluginContext["rpc"]["register"] = async () => {
    return {
      dispose: async () => undefined,
      events: {
        emit: async (...args) => {
          const [name, payload] = args;
          rpcEvents.push({ name: String(name), payload });
          if (onRpcEvent) await onRpcEvent(String(name), payload);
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
        const id = `ses_created_${sessions.size + 1}`;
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
        if (name === "execute.after") {
          toolAfterInvoker = async (event) => {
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

  const triggerToolAfter = async (input: {
    tool: string;
    sessionID: string;
    input: unknown;
    result: unknown;
    status?: string;
  }): Promise<void> => {
    if (!toolAfterInvoker) throw new Error("execute.after hook must be registered");
    await toolAfterInvoker({
      tool: input.tool,
      sessionID: input.sessionID,
      input: input.input,
      result: input.result,
      status: input.status ?? "completed",
      codemode: false,
      agent: "project-worker",
      messageID: "msg_1",
      id: "call_1",
    });
  };

  const invokeTool = async (
    name: string,
    input: unknown,
    sessionID: string,
  ): Promise<unknown> => {
    const handler = toolHandlers.get(name);
    if (!handler) throw new Error(`Tool "${name}" must be registered`);
    return handler(input, { sessionID });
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
    triggerToolBefore,
    triggerToolAfter,
    invokeTool,
    pushEvent,
    closeEvents,
    setOnRpcEvent: (fn: ((name: string, payload: unknown) => Promise<void> | void) | undefined): void => {
      onRpcEvent = fn;
    },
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

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test("v0.10 bug #2: gh pr command gate rejects PR URLs from files and tests", () => {
  assert.equal(isGhPrDetectionCommand("gh pr create --fill"), true);
  assert.equal(isGhPrDetectionCommand("cd repo && gh pr view 42 --json url"), true);
  assert.equal(isGhPrDetectionCommand("pnpm run check; gh pr create --base main"), true);
  assert.equal(isGhPrDetectionCommand("cat README.md"), false);
  assert.equal(isGhPrDetectionCommand("bun test"), false);
  assert.equal(isGhPrDetectionCommand("git log --grep 'gh pr create'"), false);
  assert.equal(isGhPrDetectionCommand("gh pr list"), false);
  assert.equal(isGhPrDetectionCommand(undefined), false);

  const url = "https://github.com/rechedev9/opencode-loom/pull/42";
  assert.deepEqual(extractPrUrlFromText(`Opened ${url}`), { prUrl: url, prNumber: 42 });
  assert.equal(extractPrUrlFromGhCommandOutput("cat README.md", `See ${url}`), undefined);
  assert.equal(extractPrUrlFromGhCommandOutput("node --test", `PR is ${url}`), undefined);
  assert.deepEqual(extractPrUrlFromGhCommandOutput("gh pr create --fill", `Created ${url}`), {
    prUrl: url,
    prNumber: 42,
  });
  assert.deepEqual(
    extractPrUrlFromGhCommandOutput("gh pr view 42 --json url", JSON.stringify({ url })),
    { prUrl: url, prNumber: 42 },
  );
});

test("v0.10 bug #2: execute.after only persists verified PRs from gh pr create/view", async () => {
  await withTempDir("opencode-projects-v010-pr-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject({ directory: dir }));
    await store.saveThread(
      makeThread({
        directory: dir,
        sessionID: "ses_worker_1",
        touchedFiles: [],
      }),
    );
    const fetchCalls: Array<{ repoDir: string; prRef: string }> = [];
    const harness = createV010Harness(dir);
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      now: () => 5000,
      snoozeCheckIntervalMs: 3_600_000,
      prWatcherIntervalMs: 3_600_000,
      autoResolveIntervalMs: 3_600_000,
      notificationBatchWindowMs: 0,
      fetchPrInfo: async (repoDir, prRef) => {
        fetchCalls.push({ repoDir, prRef });
        if (prRef.includes("/pull/42")) return makePrInfo({ title: "Real PR" });
        return undefined;
      },
    });
    try {
      const fakeUrl = "https://github.com/rechedev9/opencode-loom/pull/123";
      const realUrl = "https://github.com/rechedev9/opencode-loom/pull/42";

      await harness.triggerToolAfter({
        tool: "shell",
        sessionID: "ses_worker_1",
        input: { command: "cat README.md" },
        result: { output: { stdout: `Docs mention ${fakeUrl}` } },
      });
      await harness.triggerToolAfter({
        tool: "bash",
        sessionID: "ses_worker_1",
        input: { command: "node --test" },
        result: { content: [{ type: "text", text: `failure in ${realUrl}` }] },
      });
      let thread = await store.getThread("thr_1");
      assert.ok(thread);
      assert.equal(thread.prUrl, undefined);
      assert.equal(fetchCalls.length, 0);

      await harness.triggerToolAfter({
        tool: "shell",
        sessionID: "ses_worker_1",
        input: { command: "gh pr create --fill" },
        result: { output: { stdout: `Created ${fakeUrl}` } },
      });
      thread = await store.getThread("thr_1");
      assert.ok(thread);
      assert.equal(thread.prUrl, undefined, "gh not found in repo must be discarded");
      assert.equal(fetchCalls.length, 1);

      await harness.triggerToolAfter({
        tool: "shell",
        sessionID: "ses_worker_1",
        input: { command: "gh pr view 42 --json url" },
        result: { content: [{ type: "text", text: JSON.stringify({ url: realUrl }) }] },
      });
      thread = await store.getThread("thr_1");
      assert.ok(thread);
      assert.equal(thread.prUrl, realUrl);
      assert.equal(thread.prNumber, 42);
      assert.equal(fetchCalls.length, 2);
      assert.equal(fetchCalls[1]?.prRef, realUrl);
      assert.ok(
        harness.rpcEvents.some(
          (event) =>
            event.name === "updated" && readString(event.payload, "reason") === "thread_pr_detected",
        ),
      );
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.10 bug #2: project_report_status only accepts URL-shaped verified prUrl", async () => {
  await withTempDir("opencode-projects-v010-report-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject({ directory: dir }));
    await store.saveThread(makeThread({ directory: dir, sessionID: "ses_worker_1" }));
    const harness = createV010Harness(dir);
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      now: () => 5000,
      snoozeCheckIntervalMs: 3_600_000,
      prWatcherIntervalMs: 3_600_000,
      autoResolveIntervalMs: 3_600_000,
      notificationBatchWindowMs: 0,
      fetchPrInfo: async (_repoDir, prRef) =>
        prRef.includes("/pull/77") ? makePrInfo({ title: "Reported PR" }) : undefined,
    });
    try {
      await harness.invokeTool(
        "project_report_status",
        { subtitle: "Trabajando", prUrl: "esto no es una URL de PR https://example.com/x", notifyCoordinator: false },
        "ses_worker_1",
      );
      let thread = await store.getThread("thr_1");
      assert.ok(thread);
      assert.equal(thread.prUrl, undefined);

      await harness.invokeTool(
        "project_report_status",
        { subtitle: "Trabajando", prUrl: "https://github.com/rechedev9/opencode-loom/pull/999", notifyCoordinator: false },
        "ses_worker_1",
      );
      thread = await store.getThread("thr_1");
      assert.ok(thread);
      assert.equal(thread.prUrl, undefined);

      await harness.invokeTool(
        "project_report_status",
        { subtitle: "Listo", prUrl: "https://github.com/rechedev9/opencode-loom/pull/77", notifyCoordinator: false },
        "ses_worker_1",
      );
      thread = await store.getThread("thr_1");
      assert.ok(thread);
      assert.equal(thread.prUrl, "https://github.com/rechedev9/opencode-loom/pull/77");
      assert.equal(thread.prNumber, 77);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.10 bug #3: resolved threads receive no immediate or batched notifications", async () => {
  await withTempDir("opencode-projects-v010-notify-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject({ directory: dir }));
    await store.saveThread(
      makeThread({ id: "thr_live", directory: dir, sessionID: "ses_worker_1" }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_resolved",
        title: "Resuelto",
        directory: dir,
        sessionID: "ses_worker_2",
        status: "resolved",
        subtitle: "Resuelto hace rato",
      }),
    );
    const harness = createV010Harness(dir);
    harness.sessions.set("ses_worker_2", makeSessionInfo("ses_worker_2", dir));
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      now: () => 5000,
      snoozeCheckIntervalMs: 3_600_000,
      prWatcherIntervalMs: 3_600_000,
      autoResolveIntervalMs: 3_600_000,
      notificationBatchWindowMs: 60,
    });
    try {
      // Batched notice queued for a live thread is dropped if the thread resolves before flush.
      await harness.invokeTool(
        "project_report_status",
        { subtitle: "Avanzando", notifyCoordinator: true, summary: "avance parcial" },
        "ses_worker_1",
      );
      await store.mutateThread("thr_live", (current) => ({
        ...current,
        status: "resolved",
        subtitle: "Resuelto",
        updatedAt: 6000,
      }));
      await delay(180);
      assert.equal(harness.synthetics.length, 0);

      // Immediate notice on an already resolved thread is discarded.
      await harness.invokeTool(
        "project_report_status",
        {
          subtitle: "Cerrado",
          status: "resolved",
          notifyCoordinator: true,
          summary: "terminado",
        },
        "ses_worker_2",
      );
      await delay(30);
      assert.equal(harness.synthetics.length, 0);

      // Live threads still receive batched notifications (guard is not over-broad).
      await store.saveThread(
        makeThread({ id: "thr_other", title: "Otro", directory: dir, sessionID: "ses_worker_3" }),
      );
      harness.sessions.set("ses_worker_3", makeSessionInfo("ses_worker_3", dir));
      await harness.invokeTool(
        "project_report_status",
        { subtitle: "En curso", notifyCoordinator: true, summary: "sigo trabajando" },
        "ses_worker_3",
      );
      await waitForCondition(() => harness.synthetics.length === 1);
      assert.match(harness.synthetics[0]?.text ?? "", /sigo trabajando/);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.10 bug #3: collision notice is dropped when the counterpart resolves first", async () => {
  await withTempDir("opencode-projects-v010-collision-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject({ directory: dir }));
    await store.saveThread(
      makeThread({
        id: "thr_a",
        title: "Hilo A",
        directory: dir,
        sessionID: "ses_a",
        touchedFiles: [],
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_b",
        title: "Hilo B",
        directory: dir,
        sessionID: "ses_b",
        touchedFiles: ["src/shared.ts"],
      }),
    );
    const harness = createV010Harness(dir);
    harness.sessions.set("ses_a", makeSessionInfo("ses_a", dir));
    harness.sessions.set("ses_b", makeSessionInfo("ses_b", dir));
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      now: () => 5000,
      snoozeCheckIntervalMs: 3_600_000,
      prWatcherIntervalMs: 3_600_000,
      autoResolveIntervalMs: 3_600_000,
      notificationBatchWindowMs: 0,
    });
    try {
      harness.setOnRpcEvent(async (name, payload) => {
        if (name !== "updated") return;
        if (readString(payload, "reason") !== "thread_file_collision") return;
        // Simulate the colliding sibling being resolved between detection and notification.
        await store.mutateThread("thr_b", (current) => ({
          ...current,
          status: "resolved",
          subtitle: "Resuelto",
          updatedAt: 6000,
        }));
      });

      await harness.triggerToolBefore({
        tool: "edit",
        sessionID: "ses_a",
        input: { path: "src/shared.ts" },
      });
      const threadA = await store.getThread("thr_a");
      assert.ok(threadA);
      assert.equal(threadA.collisions?.length, 1);
      assert.equal(harness.synthetics.length, 0, "resolved counterpart must suppress collision notice");

      // When the counterpart is still active, the collision notice is delivered.
      harness.setOnRpcEvent(undefined);
      await store.saveThread(
        makeThread({
          id: "thr_c",
          title: "Hilo C",
          directory: dir,
          sessionID: "ses_c",
          touchedFiles: [],
        }),
      );
      await store.saveThread(
        makeThread({
          id: "thr_d",
          title: "Hilo D",
          directory: dir,
          sessionID: "ses_d",
          touchedFiles: ["src/other.ts"],
        }),
      );
      harness.sessions.set("ses_c", makeSessionInfo("ses_c", dir));
      harness.sessions.set("ses_d", makeSessionInfo("ses_d", dir));
      await harness.triggerToolBefore({
        tool: "edit",
        sessionID: "ses_c",
        input: { path: "src/other.ts" },
      });
      assert.equal(harness.synthetics.length, 1);
      assert.match(harness.synthetics[0]?.text ?? "", /Colisión/);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.10 bug #3: events for resolved threads never revive them", async () => {
  await withTempDir("opencode-projects-v010-events-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject({ directory: dir }));
    await store.saveThread(
      makeThread({
        id: "thr_resolved",
        directory: dir,
        sessionID: "ses_resolved",
        status: "resolved",
        subtitle: "Archivado",
      }),
    );
    const harness = createV010Harness(dir);
    harness.sessions.set("ses_resolved", makeSessionInfo("ses_resolved", dir));
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      now: () => 5000,
      snoozeCheckIntervalMs: 3_600_000,
      prWatcherIntervalMs: 3_600_000,
      autoResolveIntervalMs: 3_600_000,
      notificationBatchWindowMs: 0,
    });
    try {
      harness.pushEvent({ type: "session.execution.interrupted", sessionID: "ses_resolved" });
      harness.pushEvent({ type: "session.execution.started", sessionID: "ses_resolved" });
      harness.pushEvent({ type: "permission.asked", sessionID: "ses_resolved" });
      harness.pushEvent({ type: "session.execution.failed", sessionID: "ses_resolved" });
      await delay(150);
      const thread = await store.getThread("thr_resolved");
      assert.ok(thread);
      assert.equal(thread.status, "resolved");
      assert.equal(thread.subtitle, "Archivado");
      assert.equal(thread.waitingReason, undefined);
      assert.equal(harness.synthetics.length, 0);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});
