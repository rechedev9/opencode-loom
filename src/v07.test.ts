import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import { buildProjectHandoffMarkdown } from "./handoff.ts";
import { setupProjectsPlugin, type ProjectsPluginContext } from "./index.ts";
import { buildFanInContext, nextEscalationTier, pickRunnableQueuedThreads } from "./queue.ts";
import { ProjectsRpc } from "./rpc.ts";
import {
  CrossProjectLoopGuard,
  isCoordinatorOnlyTool,
  NotifyCooldownGuard,
  redactSensitiveText,
  resolveSafeArtifactPath,
} from "./security.ts";
import { ProjectStore } from "./store.ts";
import type {
  ArtifactRecord,
  ContextItem,
  MemoryEntry,
  ProjectRecord,
  ThreadPrInfo,
  ThreadRecord,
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

interface MockEvent {
  readonly type: string;
  readonly sessionID?: string;
  readonly data?: Record<string, unknown>;
}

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
    goal: "Construir v0.7",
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
    goal: "Implementar v0.7",
    status: "working",
    subtitle: "Trabajando",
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

function createV07MockHarness(directory: string) {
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
  const interrupts: Array<{ sessionID: string; resume?: boolean | null }> = [];
  const switchedModels: Array<{
    sessionID: string;
    model: { providerID: string; id: string; variant?: string };
  }> = [];
  const rpcEvents: Array<{ name: string; payload: unknown }> = [];
  const handlers: RpcHandlerMap = {};
  const toolHandlers = new Map<
    string,
    (input: unknown, context: Record<string, unknown>) => Promise<unknown>
  >();
  const eventQueue: MockEvent[] = [];

  let nextSessionSeq = 1;
  let closed = false;
  let waitingResolve: (() => void) | undefined;

  const pushEvent = (event: MockEvent) => {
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
      switchModel: async (input) => {
        switchedModels.push({ sessionID: input.sessionID, model: input.model });
      },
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
      interrupt: async (input) => {
        interrupts.push({ sessionID: input.sessionID, resume: input.resume });
        return { interrupted: true };
      },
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
              Promise.resolve(Reflect.apply(toolDef.execute, undefined, [input, context])),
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
    toolCtx: { sessionID: string; messageID?: string; agent?: string },
  ): Promise<unknown> => {
    const fn = toolHandlers.get(name);
    assert.ok(fn, `Tool "${name}" must be registered`);
    const controller = new AbortController();
    return fn(input, {
      sessionID: toolCtx.sessionID,
      agent: toolCtx.agent ?? "project-coordinator",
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
    interrupts,
    switchedModels,
    rpcEvents,
    toolHandlers,
    callRpc,
    callTool,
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

test("1. security.ts: resolveSafeArtifactPath, redactSensitiveText, isCoordinatorOnlyTool, CrossProjectLoopGuard y NotifyCooldownGuard", async () => {
  await withTempDir("opencode-projects-v07-sec-", async (dir) => {
    const projectDir = path.join(dir, "repo");
    const outsideDir = path.join(dir, "outside");
    await fs.mkdir(path.join(projectDir, "docs"), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(projectDir, "docs", "plan.md"), "ok\n", "utf8");
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "top-secret\n", "utf8");

    const okRel = await resolveSafeArtifactPath(projectDir, "docs/plan.md");
    assert.ok("resolvedPath" in okRel);
    assert.equal(
      okRel.resolvedPath.toLowerCase(),
      (await fs.realpath(path.join(projectDir, "docs", "plan.md"))).toLowerCase(),
    );

    const okFutureRel = await resolveSafeArtifactPath(projectDir, "./docs/new-output.md");
    assert.ok("resolvedPath" in okFutureRel);
    assert.ok(okFutureRel.resolvedPath.endsWith(path.join("docs", "new-output.md")));

    const rejectParent = await resolveSafeArtifactPath(projectDir, "../outside/secret.txt");
    assert.ok("error" in rejectParent);

    const rejectNestedDotDot = await resolveSafeArtifactPath(projectDir, "docs/../../outside/secret.txt");
    assert.ok("error" in rejectNestedDotDot);

    const rejectExternalAbs = await resolveSafeArtifactPath(
      projectDir,
      path.join(outsideDir, "secret.txt"),
    );
    assert.ok("error" in rejectExternalAbs);

    const rejectPosixAbs = await resolveSafeArtifactPath(projectDir, "/etc/passwd");
    assert.ok("error" in rejectPosixAbs);

    const rejectDriveRel = await resolveSafeArtifactPath(projectDir, "C:secret.txt");
    assert.ok("error" in rejectDriveRel);

    const rejectEmpty = await resolveSafeArtifactPath(projectDir, "   ");
    assert.ok("error" in rejectEmpty);

    const rejectNullByte = await resolveSafeArtifactPath(projectDir, "docs/plan\0.md");
    assert.ok("error" in rejectNullByte);
  });

  const rawText = [
    "Token GitHub: ghp_1234567890abcdefXYZ",
    "PAT GitHub: github_pat_11ABCDEF0123456789",
    "OpenAI: sk-test1234567890abcdef",
    "Anthropic: sk-ant-api03-abcdef123456",
    "Auth: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
    "Env: OPENAI_API_KEY=super_secret_value_123",
    'Config: SERVICE_API_KEY: "another_secret_456"',
    "Win path: C:\\Users\\alice\\Documents\\repo\\src\\index.ts",
    "Mac path: /Users/bob/Projects/app/config.json",
    "Linux path: /home/carol/work/.env",
    "Safe: src/security.ts stays untouched",
  ].join("\n");

  const redacted = redactSensitiveText(rawText);
  assert.equal(redacted.includes("ghp_1234567890abcdefXYZ"), false);
  assert.equal(redacted.includes("github_pat_11ABCDEF0123456789"), false);
  assert.equal(redacted.includes("sk-test1234567890abcdef"), false);
  assert.equal(redacted.includes("sk-ant-api03-abcdef123456"), false);
  assert.equal(redacted.includes("eyJhbGciOiJIUzI1NiJ9.payload.sig"), false);
  assert.equal(redacted.includes("super_secret_value_123"), false);
  assert.equal(redacted.includes("another_secret_456"), false);
  assert.equal(redacted.includes("alice"), false);
  assert.equal(redacted.includes("bob"), false);
  assert.equal(redacted.includes("carol"), false);

  assert.ok(redacted.includes("Token GitHub: [REDACTED]"));
  assert.ok(redacted.includes("PAT GitHub: [REDACTED]"));
  assert.ok(redacted.includes("OpenAI: [REDACTED]"));
  assert.ok(redacted.includes("Anthropic: [REDACTED]"));
  assert.ok(redacted.includes("Auth: Bearer [REDACTED]"));
  assert.ok(redacted.includes("Env: OPENAI_API_KEY=[REDACTED]"));
  assert.ok(redacted.includes("Config: SERVICE_API_KEY: [REDACTED]"));
  assert.ok(redacted.includes("Win path: <home>"));
  assert.ok(redacted.includes("Mac path: <home>"));
  assert.ok(redacted.includes("Linux path: <home>"));
  assert.ok(redacted.includes("Safe: src/security.ts stays untouched"));

  assert.equal(isCoordinatorOnlyTool("project_spawn_thread"), true);
  assert.equal(isCoordinatorOnlyTool("project_cleanup_threads"), true);
  assert.equal(isCoordinatorOnlyTool("project_send_to_thread"), true);
  assert.equal(isCoordinatorOnlyTool("project_resolve_thread"), true);
  assert.equal(isCoordinatorOnlyTool("project_message_project"), true);
  assert.equal(isCoordinatorOnlyTool("project_schedule_task"), true);
  assert.equal(isCoordinatorOnlyTool("project_snooze_thread"), true);
  assert.equal(isCoordinatorOnlyTool("project_report_status"), false);
  assert.equal(isCoordinatorOnlyTool("project_memory_write"), false);
  assert.equal(isCoordinatorOnlyTool("project_save_artifact"), false);

  const loopGuard = new CrossProjectLoopGuard({
    maxHops: 2,
    windowMs: 60_000,
    bounceWindowMs: 10_000,
  });
  assert.equal(loopGuard.checkAndRecord("", "proj_b", 1000).allowed, false);
  assert.equal(loopGuard.checkAndRecord("proj_a", "proj_a", 1000).allowed, false);

  assert.equal(loopGuard.checkAndRecord("proj_a", "proj_b", 1000).allowed, true);
  const immediateCycle = loopGuard.checkAndRecord("proj_b", "proj_a", 2000);
  assert.equal(immediateCycle.allowed, false);
  if (!immediateCycle.allowed) {
    assert.ok(immediateCycle.reason.includes("cycle"));
  }

  // After bounceWindowMs (10s), proj_b -> proj_a is allowed as hop 2 of 2.
  assert.equal(loopGuard.checkAndRecord("proj_b", "proj_a", 12_000).allowed, true);
  // Third hop within windowMs (60s) exceeds maxHops=2.
  const hopExceeded = loopGuard.checkAndRecord("proj_a", "proj_b", 25_000);
  assert.equal(hopExceeded.allowed, false);
  if (!hopExceeded.allowed) {
    assert.ok(hopExceeded.reason.includes("hop limit"));
  }
  // Once windowMs expires relative to all prior hops, messaging is allowed again.
  assert.equal(loopGuard.checkAndRecord("proj_a", "proj_b", 80_000).allowed, true);

  loopGuard.clear();
  assert.equal(loopGuard.checkAndRecord("proj_a", "proj_b", 81_000).allowed, true);

  const notifyGuard = new NotifyCooldownGuard({
    cooldownMs: 5_000,
    maxPerWindow: 3,
    windowMs: 60_000,
  });
  assert.equal(notifyGuard.checkAndRecord("", "working", 1000).allowed, false);
  assert.equal(notifyGuard.checkAndRecord("thr_1", "idle", 1000).allowed, true);

  const inCooldown = notifyGuard.checkAndRecord("thr_1", "idle", 2000);
  assert.equal(inCooldown.allowed, false);
  if (!inCooldown.allowed) {
    assert.ok(inCooldown.reason.includes("cooldown"));
  }

  // Priority transition waiting_on_you bypasses cooldown once.
  assert.equal(notifyGuard.checkAndRecord("thr_1", "waiting_on_you", 2500).allowed, true);
  // Repeating same waiting_on_you status within cooldown is blocked.
  assert.equal(notifyGuard.checkAndRecord("thr_1", "waiting_on_you", 3000).allowed, false);
  // Resolved transition bypasses cooldown and hits maxPerWindow=3.
  assert.equal(notifyGuard.checkAndRecord("thr_1", "resolved", 3500).allowed, true);
  // 4th notification inside windowMs is blocked by maxPerWindow even after cooldown.
  const rateLimited = notifyGuard.checkAndRecord("thr_1", "idle", 10_000);
  assert.equal(rateLimited.allowed, false);
  if (!rateLimited.allowed) {
    assert.ok(rateLimited.reason.includes("rate limit"));
  }

  notifyGuard.clear("thr_1");
  assert.equal(notifyGuard.checkAndRecord("thr_1", "idle", 10_000).allowed, true);
});

test("2. handoff.ts: buildProjectHandoffMarkdown redacta secretos y rutas de usuario automáticamente", () => {
  const memory: readonly MemoryEntry[] = [
    {
      key: "auth-token",
      content: "Nunca guardar Bearer eyJhbGciOiJIUzI1NiJ9.abc.def ni C:\\Users\\alice\\keys.txt",
      updatedAt: 1500,
    },
  ];
  const contextItems: readonly ContextItem[] = [
    {
      id: "ctx_home",
      kind: "folder",
      label: "Local notes",
      target: "/Users/bob/private/notes",
      addedAt: 1000,
    },
  ];
  const artifacts: readonly ArtifactRecord[] = [
    {
      id: "art_1",
      title: "Config",
      path: "docs/config.md",
      summary: "Contiene API_KEY=my_secret_key_999 y sk-ant-secret987654",
      createdAt: 1000,
      updatedAt: 1000,
    },
  ];

  const project = makeProject({
    id: "proj_sec_handoff",
    name: "Secure Handoff",
    directory: "C:\\Users\\alice\\Repos\\Alpha",
    goal: "Rotar token ghp_secret1234567890",
    instructions: "Usa /home/carol/scripts/check.sh con OPENAI_API_KEY=sk-proj12345678",
    memory,
    contextItems,
    artifacts,
  });

  const threads: readonly ThreadRecord[] = [
    makeThread({
      id: "thr_sec",
      title: "Auditar claves",
      status: "waiting_on_you",
      subtitle: "Bloqueado por sk-live987654321",
      waitingReason: "Falta GITHUB_TOKEN=ghp_abc123def456",
      worktreeDirectory: "C:\\Users\\alice\\worktrees\\wt-1",
      lastReportedSummary: "Encontrado Bearer token1234567890123456 en /Users/bob/app.ts",
    }),
  ];

  const markdown = buildProjectHandoffMarkdown(project, threads, Date.UTC(2026, 0, 1, 0, 0, 0));

  for (const leaked of [
    "ghp_secret1234567890",
    "ghp_abc123def456",
    "sk-proj12345678",
    "sk-live987654321",
    "sk-ant-secret987654",
    "eyJhbGciOiJIUzI1NiJ9.abc.def",
    "token1234567890123456",
    "my_secret_key_999",
    "alice",
    "bob",
    "carol",
  ]) {
    assert.equal(markdown.includes(leaked), false, `Expected handoff markdown to redact "${leaked}"`);
  }

  assert.ok(markdown.includes("[REDACTED]"));
  assert.ok(markdown.includes("<home>"));
  assert.ok(markdown.includes("- **Directorio:** `<home>\\Repos\\Alpha`"));
  assert.ok(markdown.includes("Worktree: `<home>\\worktrees\\wt-1`"));
  assert.ok(markdown.includes("- [folder] **Local notes**: `<home>/private/notes`"));
});

test("3. store.ts: caché en memoria, invalidación cuando otra instancia o escritura externa modifica state.json y búsquedas O(1)", async (t) => {
  await withTempDir("opencode-projects-v07-store-", async (dir) => {
    const statePath = path.join(dir, "state.json");
    const storeA = new ProjectStore(statePath);
    const storeB = new ProjectStore(statePath);

    await storeA.saveProject(
      makeProject({
        id: "proj_cache",
        name: "Cache Project",
        coordinatorSessionID: "ses_coord_cache",
      }),
    );
    await storeA.saveThread(
      makeThread({
        id: "thr_cache_1",
        projectID: "proj_cache",
        sessionID: "ses_worker_cache_1",
        title: "Cache Thread 1",
      }),
    );
    // Warm storeB cache before spying on fs.readFile so only storeFresh reads are counted below.
    await storeB.listProjects();

    const readMock = t.mock.method(fs, "readFile");
    try {
      // First read populates cache from disk without hitting readFile repeatedly afterwards.
      const storeFresh = new ProjectStore(statePath);
      const p1 = await storeFresh.getProject("proj_cache");
      assert.ok(p1);
      assert.equal(readMock.mock.callCount(), 1);

      // Repeated reads across different O(1) and list methods reuse the in-memory cache (0 additional readFile calls).
      const p2 = await storeFresh.getProject("proj_cache");
      const listed = await storeFresh.listProjects();
      const foundThread = await storeFresh.findThreadBySession("ses_worker_cache_1");
      const foundByWorker = await storeFresh.findProjectBySession("ses_worker_cache_1");
      const foundByCoord = await storeFresh.findProjectBySession("ses_coord_cache");
      assert.equal(readMock.mock.callCount(), 1);

      assert.equal(p2?.name, "Cache Project");
      assert.equal(listed.length, 1);
      assert.equal(foundThread?.id, "thr_cache_1");
      assert.equal(foundByWorker?.id, "proj_cache");
      assert.equal(foundByCoord?.id, "proj_cache");
      assert.equal(await storeFresh.findThreadBySession(""), undefined);
      assert.equal(await storeFresh.findThreadBySession("ses_unknown"), undefined);
      assert.equal(await storeFresh.findProjectBySession(""), undefined);
      assert.equal(await storeFresh.findProjectBySession("ses_unknown"), undefined);

      // Another ProjectStore instance writes to the same state.json: storeFresh invalidates via epoch/stat.
      await storeB.saveThread(
        makeThread({
          id: "thr_cache_2",
          projectID: "proj_cache",
          sessionID: "ses_worker_cache_2",
          title: "Cache Thread 2",
        }),
      );

      const foundSecond = await storeFresh.findThreadBySession("ses_worker_cache_2");
      assert.ok(foundSecond);
      assert.equal(foundSecond.title, "Cache Thread 2");
      assert.equal(readMock.mock.callCount(), 2);

      const projectBySecond = await storeFresh.findProjectBySession("ses_worker_cache_2");
      assert.equal(projectBySecond?.id, "proj_cache");
      assert.equal(readMock.mock.callCount(), 2);

      // External direct write to state.json (outside ProjectStore, changing size/mtime) also invalidates cache.
      const externalState = {
        version: 1,
        projects: {
          proj_ext: makeProject({
            id: "proj_ext",
            name: "External Project",
            coordinatorSessionID: "ses_coord_ext",
          }),
        },
        threads: {
          thr_ext: makeThread({
            id: "thr_ext",
            projectID: "proj_ext",
            sessionID: "ses_worker_ext",
            title: "External Thread",
          }),
        },
      };
      await fs.writeFile(statePath, JSON.stringify(externalState, null, 2), "utf8");

      const extThread = await storeFresh.findThreadBySession("ses_worker_ext");
      assert.ok(extThread);
      assert.equal(extThread.title, "External Thread");
      assert.equal((await storeFresh.findProjectBySession("ses_coord_ext"))?.id, "proj_ext");
      assert.equal(await storeFresh.findThreadBySession("ses_worker_cache_1"), undefined);
      assert.equal(readMock.mock.callCount(), 3);
    } finally {
      readMock.mock.restore();
    }
  });
});

test("4. queue.ts: buildFanInContext, nextEscalationTier y pickRunnableQueuedThreads (pausa y rateLimitedUntil)", () => {
  const depA = makeThread({
    id: "thr_dep_a",
    sessionID: "ses_dep_a",
    title: "Backend API",
    status: "resolved",
    branch: "feat/api",
    prUrl: "https://github.com/rechedev9/opencode-loom/pull/101",
    prInfo: makePrInfo({ state: "MERGED", checkStatus: "passing" }),
    lastReportedSummary: "Endpoint /v1/health listo",
  });
  const depB = makeThread({
    id: "thr_dep_b",
    sessionID: "ses_dep_b",
    title: "Docs Spec",
    status: "idle",
    lastReportedSummary: "Especificación escrita",
  });
  const depEmpty = makeThread({
    id: "thr_dep_empty",
    sessionID: "ses_dep_empty",
    title: "Sin datos",
    status: "resolved",
    branch: undefined,
    prUrl: undefined,
    lastReportedSummary: undefined,
  });
  const target = makeThread({
    id: "thr_fan_in",
    sessionID: "",
    status: "queued",
    dependsOn: ["thr_dep_a", "thr_dep_a", "thr_fan_in", "thr_missing", "thr_dep_empty", "thr_dep_b"],
  });

  const artifacts: readonly ArtifactRecord[] = [
    {
      id: "art_a1",
      title: "OpenAPI Schema",
      path: "docs/openapi.yaml",
      summary: "Contrato REST v1",
      threadSessionID: "ses_dep_a",
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: "art_other",
      title: "Irrelevant",
      path: "docs/other.md",
      summary: "No pertenece a deps",
      threadSessionID: "ses_unrelated",
      createdAt: 1000,
      updatedAt: 1000,
    },
  ];

  const fanIn = buildFanInContext(target, [depA, depB, depEmpty, target], artifacts);
  assert.ok(fanIn.startsWith("## Contexto de hilos previos (Fan-in)"));
  assert.ok(fanIn.includes("- **Backend API** (`thr_dep_a`, estado: resolved)"));
  assert.ok(fanIn.includes("Rama: `feat/api`"));
  assert.ok(fanIn.includes("PR: https://github.com/rechedev9/opencode-loom/pull/101 (MERGED, CI: passing)"));
  assert.ok(fanIn.includes("Resumen: Endpoint /v1/health listo"));
  assert.ok(fanIn.includes("Artefacto: **OpenAPI Schema** (`docs/openapi.yaml`) — Contrato REST v1"));
  assert.ok(fanIn.includes("- **Docs Spec** (`thr_dep_b`, estado: idle)"));
  assert.ok(fanIn.includes("Resumen: Especificación escrita"));
  assert.equal(fanIn.includes("thr_dep_empty"), false);
  assert.equal(fanIn.includes("Irrelevant"), false);
  assert.equal(fanIn.match(/Backend API/g)?.length, 1);

  assert.equal(buildFanInContext(makeThread({ id: "thr_no_deps" }), [depA], artifacts), "");
  assert.equal(
    buildFanInContext(makeThread({ id: "thr_only_empty", dependsOn: ["thr_dep_empty"] }), [depEmpty], artifacts),
    "",
  );

  assert.equal(nextEscalationTier("fast"), "standard");
  assert.equal(nextEscalationTier("standard"), "heavy");
  assert.equal(nextEscalationTier("heavy"), undefined);
  assert.equal(nextEscalationTier(undefined), undefined);

  const now = 100_000;
  const queued1 = makeThread({ id: "thr_q1", status: "queued", createdAt: 10 });
  const queued2 = makeThread({ id: "thr_q2", status: "queued", createdAt: 20 });

  const pausedProject = makeProject({ paused: true, maxConcurrentThreads: 2 });
  assert.deepEqual(pickRunnableQueuedThreads(pausedProject, [queued1, queued2], now), []);

  // Project with maxConcurrentThreads=2, 1 normal working thread, and 1 working thread with future rateLimitedUntil:
  // The rate-limited thread does not consume a working slot, so 1 slot remains free for queued1.
  const activeProject = makeProject({ paused: false, maxConcurrentThreads: 2 });
  const workingNormal = makeThread({ id: "thr_w_normal", status: "working" });
  const workingRateLimited = makeThread({
    id: "thr_w_rl",
    status: "working",
    rateLimitedUntil: now + 30_000,
  });
  const pickedWithRateLimited = pickRunnableQueuedThreads(
    activeProject,
    [workingNormal, workingRateLimited, queued1, queued2],
    now,
  );
  assert.deepEqual(
    pickedWithRateLimited.map((item) => item.id),
    ["thr_q1"],
  );

  // Once rateLimitedUntil is in the past (<= now), it consumes a working slot again, leaving 0 free slots.
  const workingExpiredRateLimit = makeThread({
    id: "thr_w_rl_expired",
    status: "working",
    rateLimitedUntil: now,
  });
  const pickedAfterExpiry = pickRunnableQueuedThreads(
    activeProject,
    [workingNormal, workingExpiredRateLimit, queued1, queued2],
    now,
  );
  assert.deepEqual(pickedAfterExpiry, []);
});

test("5. index.ts: role guard en tools, readArtifactContent con path traversal y resolveCollision (dismiss y wait con fan-in)", async () => {
  await withTempDir("opencode-projects-v07-index-", async (dir) => {
    const workDir = path.join(dir, "workspace");
    const outsideDir = path.join(dir, "outside");
    await fs.mkdir(path.join(workDir, "docs"), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(workDir, "docs", "valid.md"), "Artefacto válido\n", "utf8");
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "SECRETO_EXTERNO\n", "utf8");

    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);

    await store.saveProject(
      makeProject({
        id: "proj_v07",
        name: "Proyecto v0.7",
        directory: workDir,
        coordinatorSessionID: "ses_coord_v07",
        artifacts: [
          {
            id: "art_valid",
            title: "Válido",
            path: "docs/valid.md",
            summary: "Dentro del repo",
            threadSessionID: "ses_worker_other",
            createdAt: 1000,
            updatedAt: 1000,
          },
          {
            id: "art_trav_rel",
            title: "Traversal relativo",
            path: "../outside/secret.txt",
            summary: "Intento traversal",
            createdAt: 1000,
            updatedAt: 1000,
          },
          {
            id: "art_trav_abs",
            title: "Traversal absoluto",
            path: path.join(outsideDir, "secret.txt"),
            summary: "Ruta externa absoluta",
            createdAt: 1000,
            updatedAt: 1000,
          },
        ],
      }),
    );

    await store.saveThread(
      makeThread({
        id: "thr_worker_main",
        projectID: "proj_v07",
        sessionID: "ses_worker_main",
        title: "Hilo Principal",
        goal: "Editar módulo A",
        status: "working",
        directory: workDir,
        collisions: [
          {
            filePath: path.join(workDir, "src", "a.ts"),
            otherThreadID: "thr_worker_other",
            otherThreadTitle: "Hilo Sibling",
            detectedAt: 1000,
          },
          {
            filePath: path.join(workDir, "src", "b.ts"),
            otherThreadID: "thr_worker_third",
            otherThreadTitle: "Hilo Tercero",
            detectedAt: 1000,
          },
        ],
      }),
    );

    await store.saveThread(
      makeThread({
        id: "thr_worker_other",
        projectID: "proj_v07",
        sessionID: "ses_worker_other",
        title: "Hilo Sibling",
        goal: "Editar módulo A primero",
        status: "working",
        branch: "feat/sibling",
        lastReportedSummary: "Módulo A refactorizado sin conflictos",
        directory: workDir,
      }),
    );

    await store.saveThread(
      makeThread({
        id: "thr_worker_third",
        projectID: "proj_v07",
        sessionID: "ses_worker_third",
        title: "Hilo Tercero",
        status: "idle",
        directory: workDir,
        updatedAt: Date.now(),
      }),
    );

    const harness = createV07MockHarness(workDir);
    harness.sessions.set("ses_coord_v07", makeSessionInfo("ses_coord_v07", workDir));
    harness.sessions.set("ses_worker_main", makeSessionInfo("ses_worker_main", workDir));
    harness.sessions.set("ses_worker_other", makeSessionInfo("ses_worker_other", workDir));
    harness.sessions.set("ses_worker_third", makeSessionInfo("ses_worker_third", workDir));

    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      // 5a. Role guard: worker cannot call coordinator-only tools.
      const workerSpawn = await harness.callTool(
        "project_spawn_thread",
        { title: "No permitido", prompt: "Intentar spawn desde worker" },
        { sessionID: "ses_worker_main", agent: "project-worker" },
      );
      assert.ok(String(readProp(workerSpawn, "content")).includes("restricted to the Project Coordinator"));

      const workerCleanup = await harness.callTool(
        "project_cleanup_threads",
        { statuses: ["idle"], mode: "delete" },
        { sessionID: "ses_worker_main", agent: "project-worker" },
      );
      assert.ok(String(readProp(workerCleanup, "content")).includes("restricted to the Project Coordinator"));

      const workerSend = await harness.callTool(
        "project_send_to_thread",
        { threadID: "thr_worker_other", message: "hola" },
        { sessionID: "ses_worker_main", agent: "project-worker" },
      );
      assert.ok(String(readProp(workerSend, "content")).includes("restricted to the Project Coordinator"));

      // Verify worker attempts did not spawn or delete any threads.
      assert.equal((await store.listThreads("proj_v07")).length, 3);
      assert.ok(await store.getThread("thr_worker_third"));

      // project_save_artifact also rejects path traversal.
      const badArtifact = await harness.callTool(
        "project_save_artifact",
        { title: "Malicioso", path: "../outside/secret.txt", summary: "Escape" },
        { sessionID: "ses_worker_main", agent: "project-worker" },
      );
      assert.ok(String(readProp(badArtifact, "content")).startsWith("Invalid artifact path:"));

      // Coordinator can invoke project_spawn_thread and project_cleanup_threads.
      const coordSpawn = await harness.callTool(
        "project_spawn_thread",
        { title: "Desde Coordinador", prompt: "Tarea legítima" },
        { sessionID: "ses_coord_v07", agent: "project-coordinator" },
      );
      const spawnedContent = String(readProp(coordSpawn, "content"));
      const spawnedParsed = JSON.parse(spawnedContent);
      assert.equal(readProp(spawnedParsed, "title"), "Desde Coordinador");
      assert.equal(readProp(spawnedParsed, "status"), "working");
      const coordSpawnedID = String(readProp(spawnedParsed, "threadID"));

      // 5b. readArtifactContent blocks path traversal while reading valid inside-project files.
      const validRead = await harness.callRpc("readArtifactContent", {
        projectID: "proj_v07",
        artifactID: "art_valid",
      });
      assert.equal(readProp(validRead, "missing"), false);
      assert.equal(readProp(validRead, "truncated"), false);
      assert.equal(readProp(validRead, "content"), "Artefacto válido\n");

      const travRelRead = await harness.callRpc("readArtifactContent", {
        projectID: "proj_v07",
        artifactID: "art_trav_rel",
      });
      assert.equal(readProp(travRelRead, "missing"), true);
      assert.equal(readProp(travRelRead, "truncated"), false);
      assert.equal(readProp(travRelRead, "content"), "");

      const travAbsRead = await harness.callRpc("readArtifactContent", {
        projectID: "proj_v07",
        artifactID: "art_trav_abs",
      });
      assert.equal(readProp(travAbsRead, "missing"), true);
      assert.equal(readProp(travAbsRead, "truncated"), false);
      assert.equal(readProp(travAbsRead, "content"), "");

      // 5c. resolveCollision: "dismiss" removes targeted collision while keeping others.
      const dismissOne = await harness.callRpc("resolveCollision", {
        threadID: "thr_worker_main",
        action: "dismiss",
        otherThreadID: "thr_worker_third",
      });
      const dismissedThread = readProp(dismissOne, "thread");
      assert.equal(readArray(readProp(dismissedThread, "collisions")).length, 1);
      assert.equal(
        readProp(readArray(readProp(dismissedThread, "collisions"))[0], "otherThreadID"),
        "thr_worker_other",
      );

      // Invalid resolveCollision inputs.
      const selfWait = await harness.callRpc("resolveCollision", {
        threadID: "thr_worker_main",
        action: "wait",
        otherThreadID: "thr_worker_main",
      });
      assert.equal(readProp(selfWait, "type"), "invalid_input");

      const invalidAction = await harness.callRpc("resolveCollision", {
        threadID: "thr_worker_main",
        action: "unknown_action",
      });
      assert.equal(readProp(invalidAction, "type"), "invalid_input");

      // 5d. resolveCollision: "wait" interrupts session, queues with dependsOn, and drains with Fan-in once sibling finishes.
      const waitRes = await harness.callRpc("resolveCollision", {
        threadID: "thr_worker_main",
        action: "wait",
      });
      const waitedThread = readProp(waitRes, "thread");
      assert.equal(readProp(waitedThread, "status"), "queued");
      assert.equal(readProp(waitedThread, "subtitle"), "Esperando fin de hilo en colisión");
      assert.deepEqual(readProp(waitedThread, "dependsOn"), ["thr_worker_other"]);
      assert.equal(readProp(waitedThread, "collisions"), undefined);
      assert.equal(
        harness.interrupts.some((item) => item.sessionID === "ses_worker_main"),
        true,
      );

      // Resolve thr_worker_other -> drainProjectQueue launches thr_worker_main with Fan-in context.
      const promptsBeforeDrain = harness.prompts.length;
      await harness.callRpc("setThreadStatus", {
        threadID: "thr_worker_other",
        status: "resolved",
        subtitle: "Terminado",
      });

      const resumedMain = await store.getThread("thr_worker_main");
      assert.ok(resumedMain);
      assert.equal(resumedMain.status, "working");
      assert.equal(harness.prompts.length, promptsBeforeDrain + 1);
      const fanInPrompt = harness.prompts[harness.prompts.length - 1];
      assert.ok(fanInPrompt);
      assert.equal(fanInPrompt.sessionID, "ses_worker_main");
      assert.ok(fanInPrompt.text.includes("## Contexto de hilos previos (Fan-in)"));
      assert.ok(fanInPrompt.text.includes("Hilo Sibling"));
      assert.ok(fanInPrompt.text.includes("Módulo A refactorizado sin conflictos"));
      assert.ok(fanInPrompt.text.includes("Válido"));
      assert.ok(fanInPrompt.text.includes("docs/valid.md"));
      assert.ok(fanInPrompt.text.includes("Editar módulo A"));

      // Dismiss all remaining collisions cleanly when multiple exist.
      await store.mutateThread(coordSpawnedID, (current) => ({
        ...current,
        collisions: [
          {
            filePath: path.join(workDir, "src", "x.ts"),
            otherThreadID: "thr_worker_main",
            otherThreadTitle: "Hilo Principal",
            detectedAt: 2000,
          },
        ],
      }));
      const dismissAll = await harness.callRpc("resolveCollision", {
        threadID: coordSpawnedID,
        action: "dismiss",
      });
      assert.equal(readProp(readProp(dismissAll, "thread"), "collisions"), undefined);

      // Coordinator can cleanup idle threads.
      const coordCleanup = await harness.callTool(
        "project_cleanup_threads",
        { statuses: ["idle"], mode: "resolve" },
        { sessionID: "ses_coord_v07", agent: "project-coordinator" },
      );
      const cleanupParsed = JSON.parse(String(readProp(coordCleanup, "content")));
      assert.equal(readProp(cleanupParsed, "affected"), 1);
      assert.deepEqual(readProp(cleanupParsed, "threadIDs"), ["thr_worker_third"]);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("6. index.ts eventos v0.7: autoEscalateTier en fallo y verifyCommand gate en finalización", async () => {
  await withTempDir("opencode-projects-v07-events-", async (dir) => {
    const workDir = path.join(dir, "workspace");
    await fs.mkdir(workDir, { recursive: true });
    const statePath = path.join(dir, "state.json");
    const store = new ProjectStore(statePath);

    await store.saveProject(
      makeProject({
        id: "proj_ev",
        name: "Eventos v0.7",
        directory: workDir,
        coordinatorSessionID: "ses_coord_ev",
        autoEscalateTier: true,
        modelTiers: {
          fast: { providerID: "p", modelID: "fast-m" },
          standard: { providerID: "p", modelID: "std-m" },
          heavy: { providerID: "p", modelID: "heavy-m" },
        },
        verifyCommand: "node -e \"process.exit(1)\"",
      }),
    );

    await store.saveThread(
      makeThread({
        id: "thr_esc",
        projectID: "proj_ev",
        sessionID: "ses_esc",
        title: "Auto Escalate",
        goal: "Completar tarea difícil",
        status: "working",
        tier: "fast",
        model: "p/fast-m",
        directory: workDir,
      }),
    );

    await store.saveThread(
      makeThread({
        id: "thr_verify",
        projectID: "proj_ev",
        sessionID: "ses_verify",
        title: "Verify Gate",
        goal: "Pasar verificación",
        status: "working",
        touchedFiles: [path.join(workDir, "src", "file.ts")],
        directory: workDir,
      }),
    );

    const harness = createV07MockHarness(workDir);
    harness.sessions.set("ses_coord_ev", makeSessionInfo("ses_coord_ev", workDir));
    harness.sessions.set("ses_esc", makeSessionInfo("ses_esc", workDir));
    harness.sessions.set("ses_verify", makeSessionInfo("ses_verify", workDir));

    const dispose = await setupProjectsPlugin(harness.ctx, store);
    try {
      // 6a. session.execution.failed triggers automatic escalation fast -> standard.
      harness.pushEvent({ type: "session.execution.failed", sessionID: "ses_esc" });
      await waitForCondition(async () => {
        const t = await store.getThread("thr_esc");
        return t?.tier === "standard";
      });

      const escalated = await store.getThread("thr_esc");
      assert.ok(escalated);
      assert.equal(escalated.status, "working");
      assert.equal(escalated.tier, "standard");
      assert.equal(escalated.model, "p/std-m");
      assert.equal(escalated.escalationCount, 1);
      assert.equal(harness.switchedModels.length, 1);
      assert.deepEqual(harness.switchedModels[0], {
        sessionID: "ses_esc",
        model: { providerID: "p", id: "std-m" },
      });
      assert.equal(
        harness.prompts.some(
          (p) => p.sessionID === "ses_esc" && p.text.includes('tier "standard"'),
        ),
        true,
      );

      // 6b. Failing verifyCommand retries up to 2 times and then marks waiting_on_you.
      harness.pushEvent({ type: "session.execution.succeeded", sessionID: "ses_verify" });
      await waitForCondition(async () => {
        const t = await store.getThread("thr_verify");
        return t?.verifyAttempts === 1;
      });
      let verified = await store.getThread("thr_verify");
      assert.equal(verified?.status, "working");
      assert.equal(
        harness.prompts.some(
          (p) => p.sessionID === "ses_verify" && p.text.includes("intento 1/2"),
        ),
        true,
      );

      harness.pushEvent({ type: "session.execution.succeeded", sessionID: "ses_verify" });
      await waitForCondition(async () => {
        const t = await store.getThread("thr_verify");
        return t?.verifyAttempts === 2;
      });

      harness.pushEvent({ type: "session.execution.succeeded", sessionID: "ses_verify" });
      await waitForCondition(async () => {
        const t = await store.getThread("thr_verify");
        return t?.status === "waiting_on_you";
      });
      verified = await store.getThread("thr_verify");
      assert.equal(verified?.subtitle, "Verificación fallida");
      assert.ok(verified?.waitingReason?.includes("verifyCommand"));

      // 6c. Passing verifyCommand transitions thread to idle and clears verifyAttempts.
      await store.mutateProject("proj_ev", (current) => ({
        ...current,
        verifyCommand: "node -e \"process.exit(0)\"",
      }));
      await store.mutateThread("thr_verify", (current) => ({
        ...current,
        status: "working",
        waitingReason: undefined,
      }));
      harness.pushEvent({ type: "session.execution.succeeded", sessionID: "ses_verify" });
      await waitForCondition(async () => {
        const t = await store.getThread("thr_verify");
        return t?.status === "idle";
      });
      verified = await store.getThread("thr_verify");
      assert.equal(verified?.verifyAttempts, undefined);
      assert.equal(verified?.subtitle, "Turno terminado");
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});
