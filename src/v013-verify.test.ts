import assert from "node:assert/strict";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Plugin } from "@opencode/plugin";
import { applySetupRecommendationsToProject } from "./suggestions.ts";
import type { ProjectsRpcDeps } from "./rpc-handlers-deps.ts";
import { registerProjectsRpc } from "./rpc-handlers.ts";
import { canonicalPath } from "./paths.ts";
import { prop, readBool, readString } from "./server-helpers.ts";
import { ProjectStore } from "./store.ts";
import { createSuggestionRuntime } from "./suggestions-runtime.ts";
import { shouldRunVerifyCommand } from "./v012-verify-command.ts";
import {
  buildVerifyCommandDialogBody,
  isVerifyCommandPending,
  readCrossProjectPermissionLists,
  readSavedVerifyCommand,
} from "../gui/settings-verify-state.ts";
import type {
  ProjectRecord,
  SetupRecommendation,
  ThreadRecord,
} from "./types.ts";

type SessionInfo = Awaited<ReturnType<Plugin.Context["session"]["get"]>>;
type RpcHandler = (
  input: unknown,
  context: {
    readonly signal: AbortSignal;
    readonly error: (type: string, message: string, data?: unknown) => unknown;
  },
) => Promise<unknown>;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readGuiFile(name: string): string {
  return fs.readFileSync(path.join(repoRoot, "gui", name), "utf8");
}

function makeSessionInfo(id: string, directory: string, title?: string): SessionInfo {
  return {
    id,
    projectID: "proj_sys",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1000, updated: 1000 },
    location: { directory },
    ...(title ? { title } : {}),
  };
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "proj_1",
    name: "Alpha",
    goal: "Objetivo base",
    directory: "C:\\Repos\\Alpha",
    coordinatorSessionID: "ses_coord_1",
    instructions: "Instrucciones base",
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
    title: "Worker",
    goal: "Trabajo",
    status: "idle",
    subtitle: "En curso",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

interface RecordedEvent {
  readonly projectID: string;
  readonly reason: string;
}

interface HarnessOptions {
  readonly sessions?: Map<string, SessionInfo>;
  readonly sessionGet?: (sessionID: string) => Promise<SessionInfo | undefined>;
  readonly automationDelete?: ProjectsRpcDeps["automationDelete"];
  readonly now?: () => number;
}

function emptyUsageTotals() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    chargedUsd: 0,
    equivalentUsd: 0,
    messages: 0,
  };
}

async function createHarness(store: ProjectStore, options: HarnessOptions = {}) {
  const sessions =
    options.sessions ?? new Map<string, SessionInfo>([["ses_coord_1", makeSessionInfo("ses_coord_1", "C:\\Repos\\Alpha")]]);
  const events: RecordedEvent[] = [];
  const switchAgentCalls: unknown[] = [];
  const updateCalls: unknown[] = [];
  const automationEvents: string[] = [];

  const session: ProjectsRpcDeps["session"] = {
    get: async (input) => {
      const found = options.sessionGet
        ? await options.sessionGet(input.sessionID)
        : sessions.get(input.sessionID);
      if (!found) throw new Error(`SessionNotFoundError: ${input.sessionID}`);
      return found;
    },
    switchAgent: async (input) => {
      switchAgentCalls.push(input);
    },
    switchModel: async () => undefined,
    synthetic: async () => {
      throw new Error("not used");
    },
    interrupt: async () => ({ interrupted: true }),
    update: async (input) => {
      updateCalls.push(input);
    },
    context: async () => [],
    form: {
      list: async () => [],
      get: async () => {
        throw new Error("FormNotFoundError");
      },
      reply: async () => undefined,
    },
  };
  const nowMs = options.now ?? (() => 5000);
  const emitChange: ProjectsRpcDeps["emitChange"] = async (projectID, reason) => {
    events.push({ projectID, reason });
  };
  const crossProject: ProjectsRpcDeps["crossProject"] = {
    requestMessage: async () => ({ status: "rejected", content: "" }),
    requestRead: async () => ({ status: "rejected", content: "" }),
    requestManage: async () => ({ status: "rejected", content: "" }),
    decideApproval: async (_approvalID, decision) => ({ resolved: false, decision }),
    readSummary: async (project) => ({
      projectID: project.id,
      name: project.name,
      goal: project.goal,
      instructions: project.instructions,
      memory: [],
      threads: [],
      artifacts: [],
    }),
  };
  const base: Omit<ProjectsRpcDeps, "suggestions"> = {
    locationDirectory: "C:\\Repos\\Alpha",
    store,
    nowMs,
    session,
    permission: {
      list: async () => [],
      reply: async () => undefined,
    },
    ...(options.automationDelete ? { automationDelete: options.automationDelete } : {}),
    createProject: async () => {
      throw new Error("not used");
    },
    spawnThread: async () => undefined,
    quota: { read: async () => ({ configured: false, refreshing: false, error: null, readAt: null, providers: [] }) },
    usage: {
      breakdown: async () => ({
        today: "2026-12-28",
        sinceDay: "2026-12-28",
        freeLimits: [],
        windows: {
          today: { totals: emptyUsageTotals(), models: [], projects: [], threads: [] },
          days7: { totals: emptyUsageTotals(), models: [], projects: [], threads: [] },
          days30: { totals: emptyUsageTotals(), models: [], projects: [], threads: [] },
        },
      }),
    },
    deliverMessageToThread: async () => undefined,
    cleanupThreads: async () => undefined,
    snoozeThread: async () => undefined,
    unsnoozeThread: async () => undefined,
    buildWorkspaceOverview: async () => ({
      totalProjects: 0,
      totalWorking: 0,
      totalWaiting: 0,
      totalReview: 0,
      totalQueued: 0,
      totalSnoozed: 0,
      projects: [],
      attentionThreads: [],
    }),
    listProjectAutomations: async () => ({ automations: [], supported: false }),
    createProjectAutomation: async () => {
      throw new Error("not used");
    },
    refreshProjectPrStatus: async () => undefined,
    summarizeContextUsage: () => ({ inputTokens: 0, outputTokens: 0, costUsd: 0 }),
    syncCoordinatorContext: async () => undefined,
    syncWorkerContext: async () => undefined,
    emitChange,
    clearCollisionsWithThread: async () => undefined,
    drainProjectQueue: async () => [],
    markTurnStarted: () => undefined,
    setStepStartedAt: () => undefined,
    getStepStartedAt: () => undefined,
    crossProject,
    archiveProject: async () => undefined,
    unarchiveProject: async () => undefined,
    restartCoordinator: async () => undefined,
    pauseProject: async () => undefined,
    resumeProject: async () => undefined,
    deleteProject: async () => ({ deleted: false }),
  };
  const suggestions = createSuggestionRuntime({
    store,
    nowMs,
    spawnThread: async () => undefined,
    syncCoordinatorContext: async () => undefined,
    emitChange: (projectID, reason) => {
      automationEvents.push(reason);
      return emitChange(projectID, reason);
    },
  });
  const deps: ProjectsRpcDeps = { ...base, suggestions };
  const handlers = new Map<string, RpcHandler>();
  const rpc: Pick<Plugin.Context["rpc"], "register"> = {
    register: async (definition, registered) => {
      if (definition.id === "projects") {
        for (const [name, fn] of Object.entries(registered)) {
          if (typeof fn === "function") {
            handlers.set(name, (input, context) =>
              Promise.resolve(Reflect.apply(fn, undefined, [input, context])),
            );
          }
        }
      }
      return {
        dispose: async () => undefined,
        events: {
          emit: async (...args) => {
            void args;
          },
        },
      };
    },
  };
  await registerProjectsRpc(rpc, deps);
  const callRpc = async (method: string, input: unknown): Promise<unknown> => {
    const handler = handlers.get(method);
    assert.ok(handler, `RPC handler "${method}" must be registered`);
    return handler(input, {
      signal: new AbortController().signal,
      error: (type, message, data) => ({ __rpcError: true, type, message, data }),
    });
  };
  return {
    callRpc,
    events,
    switchAgentCalls,
    updateCalls,
    automationEvents,
    suggestionEvents: automationEvents,
  };
}
function expectRpcError(result: unknown): { type: string; message: string; data: unknown } {
  assert.equal(prop(result, "__rpcError"), true);
  const type = readString(result, "type");
  const message = readString(result, "message");
  assert.ok(type, "expected error type");
  assert.ok(message, "expected error message");
  return { type, message, data: prop(result, "data") };
}

async function withTempDir(prefix: string, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    await run(dir);
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("v0.13 verify: confirmVerifyCommand rechaza un comando distinto sin aprobar y aprueba el exacto", async () => {
  await withTempDir("loom-v013-verify-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(
      makeProject({
        id: "proj_v",
        verifyCommand: 'node -e "process.exit(1)"',
        verifyCommandPendingConfirmation: true,
      }),
    );
    const harness = await createHarness(store);
      const wrong = expectRpcError(
        await harness.callRpc("confirmVerifyCommand", {
          projectID: "proj_v",
          verifyCommand: "pnpm run check",
        }),
      );
      assert.equal(wrong.type, "invalid_input");
      assert.equal(readString(wrong.data, "reason"), "verify_command_mismatch");
      let project = await store.getProject("proj_v");
      assert.ok(project);
      assert.equal(project.verifyCommandPendingConfirmation, true);
      assert.equal(shouldRunVerifyCommand(project), false);
      assert.equal(harness.events.length, 0);

      const approved = await harness.callRpc("confirmVerifyCommand", {
        projectID: "proj_v",
        verifyCommand: '  node -e "process.exit(1)"  ',
      });
      assert.equal(prop(approved, "__rpcError"), undefined);
      project = await store.getProject("proj_v");
      assert.ok(project);
      assert.equal(project.verifyCommandPendingConfirmation, undefined);
      assert.equal(shouldRunVerifyCommand(project), true);

      const missing = expectRpcError(
        await harness.callRpc("confirmVerifyCommand", {
          projectID: "proj_missing",
          verifyCommand: "pnpm test",
        }),
      );
      assert.equal(missing.type, "not_found");
  });
});

test("v0.13 verify: apply recommendation verifyCommand aprueba el comando y enabledIndices vacío no cambia nada", async () => {
  const pendingProject = makeProject({
    verifyCommand: "pnpm old",
    verifyCommandPendingConfirmation: true,
    setupRecommendations: [
      { kind: "verifyCommand", label: "Check", value: "pnpm run check" },
      { kind: "threadStartMode", label: "Mode", value: "propose" },
    ],
  });
  const recommendations: SetupRecommendation[] = [
    { kind: "verifyCommand", label: "Check", value: "pnpm run check" },
    { kind: "threadStartMode", label: "Mode", value: "propose" },
  ];
  const noChanges = applySetupRecommendationsToProject(pendingProject, recommendations, []);
  assert.deepEqual(noChanges, pendingProject);

  const applied = applySetupRecommendationsToProject(pendingProject, recommendations, [0]);
  assert.equal(applied.verifyCommand, "pnpm run check");
  assert.equal(applied.verifyCommandPendingConfirmation, undefined);
  assert.equal(shouldRunVerifyCommand(applied), true);
  assert.equal(applied.threadStartMode, undefined);
  assert.equal(applied.setupRecommendations, undefined);

  await withTempDir("loom-v013-suggest-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(pendingProject);
    const harness = await createHarness(store);
    const unchanged = await harness.callRpc("applySetupRecommendations", {
      projectID: "proj_1",
      enabledIndices: [],
    });
    assert.equal(prop(unchanged, "__rpcError"), undefined);
    const before = await store.getProject("proj_1");
    assert.ok(before);
    assert.equal(before.verifyCommand, "pnpm old");
    assert.equal(before.verifyCommandPendingConfirmation, true);
    assert.equal(before.setupRecommendations?.length, 2);
    assert.equal(harness.suggestionEvents.includes("setup_applied"), false);

    const approved = await harness.callRpc("applySetupRecommendations", {
      projectID: "proj_1",
      enabledIndices: [0],
    });
    assert.equal(prop(approved, "__rpcError"), undefined);
    const after = await store.getProject("proj_1");
    assert.ok(after);
    assert.equal(after.verifyCommand, "pnpm run check");
    assert.equal(after.verifyCommandPendingConfirmation, undefined);
    assert.equal(shouldRunVerifyCommand(after), true);
    assert.equal(after.setupRecommendations, undefined);
    assert.equal(harness.suggestionEvents.includes("setup_applied"), true);
  });
});

test("v0.13 verify: deleteAutomation devuelve error tipado si falla o no hay API", async () => {
  await withTempDir("loom-v013-delete-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject());
    const failing = await createHarness(store, {
      automationDelete: async () => {
        throw new Error("automation backend down");
      },
    });
    const failure = expectRpcError(
      await failing.callRpc("deleteAutomation", { projectID: "proj_1", automationID: "auto_1" }),
    );
    assert.equal(failure.type, "unavailable");
    assert.equal(readString(failure.data, "reason"), "automation_delete_failed");
    assert.match(failure.message, /automation backend down/);

    const unsupported = await createHarness(store);
    const unsupportedErr = expectRpcError(
      await unsupported.callRpc("deleteAutomation", { projectID: "proj_1", automationID: "auto_1" }),
    );
    assert.equal(unsupportedErr.type, "unavailable");
    assert.equal(readString(unsupportedErr.data, "reason"), "automations_unsupported");

    const missing = expectRpcError(
      await unsupported.callRpc("deleteAutomation", { projectID: "proj_1", automationID: "  " }),
    );
    assert.equal(missing.type, "invalid_input");

    const deletedIDs: string[] = [];
    const working = await createHarness(store, {
      automationDelete: async (input) => {
        deletedIDs.push(input.automationID);
      },
    });
    const ok = await working.callRpc("deleteAutomation", {
      projectID: "proj_1",
      automationID: "auto_ok",
    });
    assert.deepEqual(ok, { deleted: true });
    assert.deepEqual(deletedIDs, ["auto_ok"]);
    assert.equal(working.events.some((event) => event.reason === "automation_deleted"), true);
  });
});

test("v0.13 verify: adoptSession concurrente crea un solo proyecto y no toca la sesión si no puede guardar", async () => {
  await withTempDir("loom-v013-adopt-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    let releaseHold: (() => void) | undefined;
    const hold = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    let arrivals = 0;
    const sessions = new Map<string, SessionInfo>([
      ["ses_race", makeSessionInfo("ses_race", dir)],
      ["ses_fail", makeSessionInfo("ses_fail", dir)],
    ]);
    const harness = await createHarness(store, {
      sessions,
      sessionGet: async (sessionID) => {
        if (sessionID === "ses_race") {
          arrivals += 1;
          if (arrivals >= 2) {
            if (releaseHold) releaseHold();
          } else {
            setTimeout(() => {
              if (releaseHold) releaseHold();
            }, 30);
          }
          await hold;
        }
        return sessions.get(sessionID);
      },
    });
    const [first, second] = await Promise.all([
      harness.callRpc("adoptSession", { sessionID: "ses_race", name: "Race A" }),
      harness.callRpc("adoptSession", { sessionID: "ses_race", name: "Race B" }),
    ]);
    assert.equal(prop(first, "__rpcError"), undefined);
    assert.equal(prop(second, "__rpcError"), undefined);
    const projects = await store.listProjects();
    assert.equal(projects.length, 1);
    assert.equal(projects[0]?.coordinatorSessionID, "ses_race");
    assert.equal(harness.switchAgentCalls.length, 1);
    assert.equal(harness.updateCalls.length, 1);

    const originalSaveProject = store.saveProject.bind(store);
    store.saveProject = async () => {
      throw new Error("disk full");
    };
    const switchBefore = harness.switchAgentCalls.length;
    const updateBefore = harness.updateCalls.length;
    await assert.rejects(
      () => harness.callRpc("adoptSession", { sessionID: "ses_fail", name: "Fail" }),
      /disk full/,
    );
    assert.equal(harness.switchAgentCalls.length, switchBefore);
    assert.equal(harness.updateCalls.length, updateBefore);
    assert.equal((await store.listProjects()).length, 1);
    store.saveProject = originalSaveProject;
  });
});

test("v0.13 verify: adoptSession guarda la carpeta canónica", async () => {
  await withTempDir("loom-v013-canonical-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    const realDir = path.join(dir, "real-folder");
    await fsPromises.mkdir(realDir, { recursive: true });
    const alias = path.join(dir, "alias-folder");
    await fsPromises.symlink(realDir, alias, "dir");
    const sessions = new Map<string, SessionInfo>([
      ["ses_link", makeSessionInfo("ses_link", alias)],
      ["ses_coord_1", makeSessionInfo("ses_coord_1", "C:\\Repos\\Alpha")],
    ]);
    const harness = await createHarness(store, { sessions });
    const adopted = await harness.callRpc("adoptSession", { sessionID: "ses_link", name: "Link" });
    assert.equal(prop(adopted, "__rpcError"), undefined);
    const project = await store.findProjectBySession("ses_link");
    assert.ok(project);
    const expected = canonicalPath(realDir);
    assert.equal(project.directory, expected);
    assert.notEqual(project.directory, alias);
    assert.equal(project.contextItems[0]?.target, expected);
  });
});

test("v0.13 verify: moveSessionToProject concurrente no duplica hilos para la misma sesión", async () => {
  await withTempDir("loom-v013-move-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject({ id: "proj_a", coordinatorSessionID: "ses_coord_a" }));
    await store.saveProject(makeProject({ id: "proj_b", coordinatorSessionID: "ses_coord_b" }));
    const sessions = new Map<string, SessionInfo>([
      ["ses_shared", makeSessionInfo("ses_shared", dir, "Sesión compartida")],
      ["ses_coord_1", makeSessionInfo("ses_coord_1", dir)],
    ]);
    const harness = await createHarness(store, {
      sessions,
      sessionGet: async (sessionID) => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 20);
        });
        return sessions.get(sessionID);
      },
    });
    const [first, second] = await Promise.all([
      harness.callRpc("moveSessionToProject", { projectID: "proj_a", sessionID: "ses_shared" }),
      harness.callRpc("moveSessionToProject", { projectID: "proj_b", sessionID: "ses_shared" }),
    ]);
    assert.equal(prop(first, "__rpcError"), undefined);
    assert.equal(prop(second, "__rpcError"), undefined);
    const allThreads = await store.listAllThreads();
    assert.equal(allThreads.length, 1);
    assert.equal(allThreads[0]?.sessionID, "ses_shared");
    const firstThread = prop(first, "thread");
    const secondThread = prop(second, "thread");
    assert.equal(readString(firstThread, "id"), allThreads[0]?.id);
    assert.equal(readString(secondThread, "id"), allThreads[0]?.id);
    const movedIn = (await store.listThreads("proj_a")).length + (await store.listThreads("proj_b")).length;
    assert.equal(movedIn, 1);
  });
});

test("v0.13 contrato: updateProject limpia listas al desactivar acceso externo sin borrar permisos en guardados normales", async () => {
  await withTempDir("loom-v013-cross-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(
      makeProject({
        allowExternalAccess: true,
        allowCrossProjectMessaging: true,
        crossProjectAllowList: ["proj_msg"],
        crossProjectReadAllowList: ["proj_read"],
        crossProjectManageAllowList: ["proj_manage"],
      }),
    );
    const harness = await createHarness(store);
    const off = await harness.callRpc("updateProject", {
      projectID: "proj_1",
      allowExternalAccess: false,
    });
    assert.equal(prop(off, "__rpcError"), undefined);
    let project = await store.getProject("proj_1");
    assert.ok(project);
    assert.equal(project.allowExternalAccess, false);
    assert.equal(project.crossProjectReadAllowList, undefined);
    assert.equal(project.crossProjectManageAllowList, undefined);
    assert.deepEqual(project.crossProjectAllowList, ["proj_msg"]);

    await store.saveProject({
      ...project,
      allowExternalAccess: undefined,
      allowCrossProjectMessaging: true,
      crossProjectAllowList: ["proj_msg"],
      crossProjectReadAllowList: ["proj_read"],
      crossProjectManageAllowList: ["proj_manage"],
    });
    const fullSave = await harness.callRpc("updateProject", {
      projectID: "proj_1",
      name: "Alpha",
      goal: "Objetivo base",
      instructions: "Instrucciones base",
      pinned: true,
      paused: false,
      coordinatorModel: "",
      threadModel: "",
      modelTiers: { fast: "", standard: "", heavy: "" },
      allowCrossProjectMessaging: true,
      allowExternalAccess: false,
      maxConcurrentThreads: 0,
      verifyCommand: "",
      autoFixCi: false,
      autoEscalateTier: false,
      autoContinueAfterLimit: true,
      notifications: "important",
      threadStartMode: "auto",
      icon: "",
      color: "",
    });
    assert.equal(prop(fullSave, "__rpcError"), undefined);
    project = await store.getProject("proj_1");
    assert.ok(project);
    assert.deepEqual(project.crossProjectReadAllowList, ["proj_read"]);
    assert.deepEqual(project.crossProjectManageAllowList, ["proj_manage"]);
    assert.deepEqual(project.crossProjectAllowList, ["proj_msg"]);

    const fullSaveAgain = await harness.callRpc("updateProject", {
      projectID: "proj_1",
      allowExternalAccess: false,
      allowCrossProjectMessaging: true,
      name: "Alpha 2",
    });
    assert.equal(prop(fullSaveAgain, "__rpcError"), undefined);
    project = await store.getProject("proj_1");
    assert.ok(project);
    assert.deepEqual(project.crossProjectReadAllowList, ["proj_read"]);
    assert.deepEqual(project.crossProjectManageAllowList, ["proj_manage"]);

    const messagingOff = await harness.callRpc("updateProject", {
      projectID: "proj_1",
      allowCrossProjectMessaging: false,
    });
    assert.equal(prop(messagingOff, "__rpcError"), undefined);
    project = await store.getProject("proj_1");
    assert.ok(project);
    assert.equal(project.crossProjectAllowList, undefined);
    assert.deepEqual(project.crossProjectReadAllowList, ["proj_read"]);
    assert.deepEqual(project.crossProjectManageAllowList, ["proj_manage"]);

    const revoked = await harness.callRpc("updateProject", {
      projectID: "proj_1",
      revokeCrossProjectPermissions: true,
    });
    assert.equal(prop(revoked, "__rpcError"), undefined);
    project = await store.getProject("proj_1");
    assert.ok(project);
    assert.equal(project.crossProjectReadAllowList, undefined);
    assert.equal(project.crossProjectManageAllowList, undefined);
    assert.equal(readBool(project, "allowExternalAccess"), false);
  });
});

test("v0.13 GUI: helpers de comando pendiente y permisos entre proyectos", () => {
  assert.equal(readSavedVerifyCommand({ verifyCommand: "  pnpm run check  " }), "pnpm run check");
  assert.equal(readSavedVerifyCommand({}), "");
  assert.equal(
    isVerifyCommandPending({ verifyCommand: "pnpm run check", verifyCommandPendingConfirmation: true }),
    true,
  );
  assert.equal(isVerifyCommandPending({ verifyCommand: "pnpm run check" }), false);
  assert.equal(
    isVerifyCommandPending({ verifyCommand: "  ", verifyCommandPendingConfirmation: true }),
    false,
  );
  const body = buildVerifyCommandDialogBody('node -e "process.exit(1)"');
  assert.match(body, /node -e "process\.exit\(1\)"/);
  assert.match(body, /automáticamente al terminar los hilos/);
  assert.deepEqual(
    readCrossProjectPermissionLists({
      crossProjectReadAllowList: ["proj_a", "proj_b"],
      crossProjectManageAllowList: ["proj_c"],
    }),
    { read: ["proj_a", "proj_b"], manage: ["proj_c"] },
  );
});

test("v0.13 GUI static: diálogo al guardar, confirmación en Ajustes, fallo al borrar y revocación", () => {
  const actions = readGuiFile("rpc-actions-settings.ts");
  const saveBody = actions.slice(
    actions.indexOf("function handleSaveProjectSettings"),
    actions.indexOf("function handleWriteMemory"),
  );
  assert.match(saveBody, /ConfirmAsync/);
  assert.match(saveBody, /buildVerifyCommandDialogBody\(savedVerifyCommand, I18n\)/);
  assert.match(saveBody, /"confirmVerifyCommand"/);
  assert.match(saveBody, /verifyCommand:\s*savedVerifyCommand/);
  assert.match(saveBody, /allowExternalAccessChanged/);
  assert.match(saveBody, /settings\.verifyPendingLeave/);

  const deleteBody = actions.slice(
    actions.indexOf("function handleDeleteAutomation"),
    actions.indexOf("function handleToggleProjectPause"),
  );
  assert.match(deleteBody, /getBool\(unwrapRpc\(res\.json\), "deleted"\) === true/);
  assert.match(deleteBody, /toastError\(/);
  assert.match(deleteBody, /reportRpcFailure/);

  const settings = readGuiFile("settings.ts");
  assert.match(settings, /isVerifyCommandPending/);
  assert.match(settings, /renderVerifyPendingSection/);
  assert.match(settings, /confirmVerifyCommandForApp/);
  assert.match(settings, /renderCrossProjectPermissionsSection/);
  assert.match(settings, /revokeCrossProjectPermissionsForApp/);

  const sections = readGuiFile("settings-sections.ts");
  assert.match(sections, /settings\.verifyPendingNotice/);
  assert.match(sections, /settings\.verifyPendingConfirm/);
  assert.match(sections, /settings\.verifyPendingSaved/);
  assert.match(sections, /settings\.crossPermsRevoke/);
  assert.match(sections, /settings\.crossPermsRead/);

  const verifyHelper = readGuiFile("settings-verify.ts");
  const confirmPayload = verifyHelper.slice(
    verifyHelper.indexOf("confirmVerifyCommandForApp"),
    verifyHelper.indexOf("revokeCrossProjectPermissionsForApp"),
  );
  assert.match(confirmPayload, /"confirmVerifyCommand"/);
  assert.match(confirmPayload, /verifyCommand,/);
  assert.match(verifyHelper, /revokeCrossProjectPermissions: true/);

  const suggestedThreads = readGuiFile("suggested-threads.ts");
  assert.match(suggestedThreads, /description:\s*rec\.value/);
});
