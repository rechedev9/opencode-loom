import assert from "node:assert/strict";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Plugin } from "@opencode/plugin";
import {
  MAX_PROJECT_INSTRUCTIONS_CHARS as GUI_MAX_INSTRUCTIONS_CHARS,
  formatInstructionsCounter,
  instructionsLength,
  instructionsLimitError,
  isInstructionsOverLimit,
} from "../gui/input-limits.ts";
import {
  normalizeNotificationSetting,
  shouldCountWaitingBadge,
  shouldNotifyThreadTransition,
  shouldSuppressDesktopNotification,
} from "../gui/notifications.ts";
import {
  classifyRpcFailure,
  formatRpcActionError,
  formatRpcBlockedMessage,
  isRpcPermissionRevoked,
  isTransientReloadFailure,
  repliedFalseErrorMessage,
} from "../gui/rpc-failure.ts";
import { isSettingsDraftDirty, rebaseDraftField, type SettingsDraftFields } from "../gui/settings-dirty.ts";
import { threadActionBusyKey } from "../gui/thread-action-state.ts";
import {
  MAX_PROJECT_INSTRUCTIONS_CHARS,
  appendInstructionsWithinLimit,
  checkProjectInstructions,
} from "./instructions.ts";
import { setupProjectsPlugin, type ProjectsPluginContext, type ProjectsPluginOptions } from "./index.ts";
import { prop, readString } from "./server-helpers.ts";
import { ProjectStore } from "./store.ts";
import { applySetupRecommendationsToProject } from "./suggestions.ts";
import type { ProjectRecord, SetupRecommendation } from "./types.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const guiDir = path.join(repoRoot, "gui");

function readGuiFile(name: string): string {
  return fs.readFileSync(path.join(guiDir, name), "utf8");
}

function extractFunctionBody(source: string, functionName: string): string {
  const marker = `function ${functionName}(`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `Expected function ${functionName} in gui source`);
  const braceStart = source.indexOf("{", start);
  assert.notEqual(braceStart, -1, `Expected body for function ${functionName}`);
  let depth = 0;
  for (let index = braceStart; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(braceStart, index + 1);
    }
  }
  throw new Error(`Unclosed body for function ${functionName}`);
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

type SessionInfo = Awaited<ReturnType<Plugin.Context["session"]["get"]>>;

const FAST_OPTIONS: ProjectsPluginOptions = {
  snoozeCheckIntervalMs: 3_600_000,
  prWatcherIntervalMs: 3_600_000,
  autoResolveIntervalMs: 3_600_000,
  notificationBatchWindowMs: 0,
  firstTurnSetup: false,
};

function createInstructionsHarness(directory: string) {
  const sessions = new Map<string, SessionInfo>();
  const rpcHandlers = new Map<
    string,
    (input: unknown, context: { signal: AbortSignal; error: (type: string, message: string, data?: unknown) => unknown }) => Promise<unknown>
  >();
  const eventQueue: Array<{ type: string }> = [];
  let waitingResolve: (() => void) | undefined;
  let closed = false;
  let nextCreatedSession = 1;

  sessions.set("ses_coord_1", makeSessionInfo("ses_coord_1", directory));
  sessions.set("ses_free_1", makeSessionInfo("ses_free_1", directory));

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
      switchModel: async () => undefined,
      prompt: async () => {
        throw new Error("prompt is not expected in instruction-limit tests");
      },
      synthetic: async (input) => ({
        id: "msg_syn_1",
        sessionID: input.sessionID,
        time: { created: 1000 },
        type: "synthetic",
        payload: { text: input.text },
        delivery: "queue",
      }),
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
      transform: async () => ({ dispose: async () => undefined }),
      hook: async () => ({ dispose: async () => undefined }),
    },
    rpc: {
      register: async (_def, handlers) => {
        for (const [key, value] of Object.entries(handlers)) {
          rpcHandlers.set(
            key,
            (input, context) => Promise.resolve(Reflect.apply(value, undefined, [input, context])),
          );
        }
        return {
          dispose: async () => undefined,
          events: { emit: async () => undefined },
        };
      },
    },
    event: {
      subscribe: subscribeEvents,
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

  const closeEvents = (): void => {
    closed = true;
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = undefined;
      resolve();
    }
  };

  return { ctx, callRpc, closeEvents };
}

function rpcErrorReason(result: unknown): string | undefined {
  if (prop(result, "__rpcError") !== true) return undefined;
  return readString(prop(result, "data"), "reason");
}

function snapshotProject(result: unknown): unknown {
  return prop(prop(result, "snapshot"), "project");
}

test("v0.12 instructions: pure validation enforces the 16.000 character limit", () => {
  assert.equal(MAX_PROJECT_INSTRUCTIONS_CHARS, 16000);
  assert.equal(GUI_MAX_INSTRUCTIONS_CHARS, MAX_PROJECT_INSTRUCTIONS_CHARS);

  const exact = "a".repeat(16000);
  const tooLong = "a".repeat(16001);
  assert.equal(checkProjectInstructions(exact).ok, true);
  assert.equal(checkProjectInstructions(`  ${exact}  `).ok, true);
  const rejected = checkProjectInstructions(tooLong);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.length, 16001);
  assert.match(rejected.error ?? "", /16\.001/);
  assert.match(rejected.error ?? "", /16\.000/);
  assert.equal(checkProjectInstructions(undefined).ok, true);
  assert.equal(checkProjectInstructions("   ").value, "");
});

test("v0.12 instructions: setup recommendation appends stay under the limit", () => {
  assert.equal(appendInstructionsWithinLimit("base", "extra"), "base\n\nextra");
  assert.equal(appendInstructionsWithinLimit("", "  solo  "), "solo");
  assert.equal(appendInstructionsWithinLimit("base", "   "), "base");
  const base = "b".repeat(15990);
  const capped = appendInstructionsWithinLimit(base, "c".repeat(100));
  assert.equal(capped.length, 16000);
  assert.ok(capped.endsWith("…"));
  const full = "f".repeat(16000);
  assert.equal(appendInstructionsWithinLimit(full, "extra"), full);

  const project: ProjectRecord = {
    id: "proj_1",
    name: "Alpha",
    goal: "",
    directory: "C:\\Repos\\Alpha",
    coordinatorSessionID: "ses_coord_1",
    instructions: full,
    pinned: true,
    paused: false,
    contextItems: [],
    memory: [],
    artifacts: [],
    createdAt: 1000,
    updatedAt: 1000,
  };
  const recommendations: SetupRecommendation[] = [
    { kind: "instructions", label: "Reglas", value: "x".repeat(500) },
  ];
  const applied = applySetupRecommendationsToProject(project, recommendations);
  assert.equal(applied.instructions.length, 16000);
});

test("v0.12 instructions: RPC rejects >16000 chars on create/update/adopt and keeps previous instructions", async () => {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "loom-v012-instructions-"));
  const store = new ProjectStore(path.join(dir, "state.json"));
  const harness = createInstructionsHarness(dir);
  const dispose = await setupProjectsPlugin(harness.ctx, store, FAST_OPTIONS);
  try {
    const tooLong = "x".repeat(16001);
    const exact = "y".repeat(16000);

    const rejectedCreate = await harness.callRpc("createProject", {
      name: "Demasiado largo",
      instructions: tooLong,
    });
    assert.equal(rpcErrorReason(rejectedCreate), "instructions_too_long");
    const listAfterReject = await harness.callRpc("listProjects", {});
    assert.equal(prop(listAfterReject, "projects") instanceof Array, true);
    const projectsAfterReject = prop(listAfterReject, "projects");
    assert.equal(Array.isArray(projectsAfterReject) ? projectsAfterReject.length : -1, 0);

    const created = await harness.callRpc("createProject", { name: "Alpha", instructions: exact });
    const createdProject = snapshotProject(created);
    const projectID = readString(createdProject, "id") ?? "";
    assert.ok(projectID.length > 0);
    assert.equal(readString(createdProject, "instructions")?.length, 16000);
    assert.equal(readString(createdProject, "color"), undefined);

    const rejectedUpdate = await harness.callRpc("updateProject", {
      projectID,
      instructions: tooLong,
      name: "Nombre que no debe aplicarse",
    });
    assert.equal(rpcErrorReason(rejectedUpdate), "instructions_too_long");
    const afterReject = snapshotProject(await harness.callRpc("getProject", { projectID }));
    assert.equal(readString(afterReject, "instructions")?.length, 16000);
    assert.equal(readString(afterReject, "name"), "Alpha");

    const shortUpdate = await harness.callRpc("updateProject", {
      projectID,
      instructions: "Instrucciones breves",
    });
    assert.equal(readString(snapshotProject(shortUpdate), "instructions"), "Instrucciones breves");

    const acceptedUpdate = await harness.callRpc("updateProject", { projectID, instructions: exact });
    assert.equal(readString(snapshotProject(acceptedUpdate), "instructions")?.length, 16000);

    const rejectedAdopt = await harness.callRpc("adoptSession", {
      sessionID: "ses_free_1",
      name: "Adoptado largo",
      instructions: tooLong,
    });
    assert.equal(rpcErrorReason(rejectedAdopt), "instructions_too_long");
    const listBeforeAdopt = prop(await harness.callRpc("listProjects", {}), "projects");
    assert.equal(Array.isArray(listBeforeAdopt) ? listBeforeAdopt.length : -1, 1);

    const adopted = await harness.callRpc("adoptSession", {
      sessionID: "ses_free_1",
      name: "Adoptado",
      instructions: exact,
    });
    const adoptedProject = snapshotProject(adopted);
    assert.equal(readString(adoptedProject, "instructions")?.length, 16000);
    const listAfterAdopt = prop(await harness.callRpc("listProjects", {}), "projects");
    assert.equal(Array.isArray(listAfterAdopt) ? listAfterAdopt.length : -1, 2);
  } finally {
    harness.closeEvents();
    await dispose();
  }
});

test("v0.12 settings RPC: color clears with empty string and single-field updates keep the rest", async () => {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "loom-v012-settings-"));
  const store = new ProjectStore(path.join(dir, "state.json"));
  const harness = createInstructionsHarness(dir);
  const dispose = await setupProjectsPlugin(harness.ctx, store, FAST_OPTIONS);
  try {
    const created = await harness.callRpc("createProject", {
      name: "Colorido",
      color: "#ff0000",
      icon: "folder",
    });
    const projectID = readString(snapshotProject(created), "id") ?? "";
    assert.equal(readString(snapshotProject(created), "color"), "#ff0000");

    const pinned = await harness.callRpc("updateProject", { projectID, pinned: false });
    assert.equal(readString(snapshotProject(pinned), "color"), "#ff0000");
    assert.equal(readString(snapshotProject(pinned), "name"), "Colorido");

    const cleared = await harness.callRpc("updateProject", { projectID, color: "" });
    assert.equal(readString(snapshotProject(cleared), "color"), undefined);
    const fetched = await harness.callRpc("getProject", { projectID });
    assert.equal(readString(snapshotProject(fetched), "color"), undefined);
  } finally {
    harness.closeEvents();
    await dispose();
  }
});

test("v0.12 GUI pure helpers: RPC failure classification and replied:false", () => {
  assert.equal(isRpcPermissionRevoked({ status: 403 }), true);
  assert.equal(isRpcPermissionRevoked({ status: 500, error: "Capability revoked" }), true);
  assert.equal(isRpcPermissionRevoked({ status: 500, error: "server-rpc not allowed" }), true);
  assert.equal(isRpcPermissionRevoked({ status: 500, error: "boom", text: "forbidden" }), true);
  assert.equal(isRpcPermissionRevoked({ status: 500, error: "boom" }), false);

  assert.equal(isTransientReloadFailure({ status: 0 }), true);
  assert.equal(isTransientReloadFailure({ status: 404 }), true);
  assert.equal(isTransientReloadFailure({ status: 502 }), true);
  assert.equal(isTransientReloadFailure({ status: 503 }), true);
  assert.equal(isTransientReloadFailure({ status: 403 }), false);
  assert.equal(isTransientReloadFailure({ status: 500 }), false);

  assert.equal(classifyRpcFailure({ status: 403 }), "revoked");
  assert.equal(classifyRpcFailure({ status: 503 }), "transient");
  assert.equal(classifyRpcFailure({ status: 400, error: "bad" }), "error");

  assert.equal(formatRpcBlockedMessage({ status: 403, error: "Capability denied" }), "RPC bloqueado (403): Capability denied");
  assert.equal(formatRpcBlockedMessage({ status: 403, text: "Nope" }), "RPC bloqueado (403): Nope");
  assert.equal(formatRpcBlockedMessage({ status: 403 }), "RPC bloqueado (403): sin detalle");
  assert.equal(formatRpcActionError({ status: 400, error: "  detalle  " }, "fallback"), "detalle");
  assert.equal(formatRpcActionError({ status: 400, error: "   " }, "fallback"), "fallback");
  assert.equal(formatRpcActionError({ status: 400 }, "fallback"), "fallback");

  assert.equal(repliedFalseErrorMessage({ replied: true }), null);
  assert.equal(repliedFalseErrorMessage({}), null);
  assert.equal(repliedFalseErrorMessage(null), null);
  assert.equal(repliedFalseErrorMessage("replied"), null);
  const repliedFalse = repliedFalseErrorMessage({ replied: false });
  assert.ok(typeof repliedFalse === "string" && repliedFalse.includes("sesión"));
});

test("v0.12 GUI pure helpers: desktop notification gate silences only the project being viewed", () => {
  const base = {
    notifiedProjectID: "proj_a",
    openProjectID: "proj_a",
    windowVisible: true,
    windowFocused: true,
  };
  assert.equal(shouldSuppressDesktopNotification(base), true);
  assert.equal(shouldSuppressDesktopNotification({ ...base, openProjectID: "proj_b" }), false);
  assert.equal(shouldSuppressDesktopNotification({ ...base, openProjectID: null }), false);
  assert.equal(shouldSuppressDesktopNotification({ ...base, windowFocused: false }), false);
  assert.equal(shouldSuppressDesktopNotification({ ...base, windowVisible: false }), false);

  assert.equal(normalizeNotificationSetting(undefined), "important");
  assert.equal(shouldNotifyThreadTransition("off", true, false), false);
  assert.equal(shouldNotifyThreadTransition("important", true, false), true);
  assert.equal(shouldNotifyThreadTransition("important", false, true), false);
  assert.equal(shouldNotifyThreadTransition("all", false, true), true);
  assert.equal(shouldCountWaitingBadge("off"), false);
  assert.equal(shouldCountWaitingBadge("important", true), false);
  assert.equal(shouldCountWaitingBadge("important", false), true);
});

test("v0.12 GUI pure helpers: settings draft dirty detection and instructions counter", () => {
  const saved: SettingsDraftFields = {
    name: "Alpha",
    goal: "Objetivo",
    instructions: "Reglas",
    coordinatorModel: "google-ai-plan/gemini-helium",
    threadModel: "",
    tierFast: "",
    tierStandard: "google-ai-plan/gemini-helium",
    tierHeavy: "",
    maxConcurrent: "0",
    verifyCommand: "pnpm run check",
    threadStartMode: "auto",
  };
  assert.equal(isSettingsDraftDirty({ ...saved }, saved), false);
  assert.equal(isSettingsDraftDirty({ ...saved, name: "  Alpha  " }, saved), false);
  assert.equal(isSettingsDraftDirty({ ...saved, goal: "Otro" }, saved), true);
  assert.equal(isSettingsDraftDirty({ ...saved, tierHeavy: "x/y" }, saved), true);
  assert.equal(isSettingsDraftDirty({ ...saved, maxConcurrent: "3" }, saved), true);
  assert.equal(isSettingsDraftDirty({ ...saved, threadStartMode: "propose" }, saved), true);
  assert.equal(isSettingsDraftDirty({ ...saved, verifyCommand: "" }, saved), true);

  assert.equal(instructionsLength("  hola  "), 4);
  assert.equal(formatInstructionsCounter("hola"), "4 / 16.000 caracteres");
  assert.equal(formatInstructionsCounter("a".repeat(16000)), "16.000 / 16.000 caracteres");
  assert.equal(isInstructionsOverLimit("a".repeat(16000)), false);
  assert.equal(isInstructionsOverLimit("a".repeat(16001)), true);
  assert.equal(instructionsLimitError("a".repeat(16000)), null);
  assert.match(instructionsLimitError("a".repeat(16001)) ?? "", /16\.001/);

  assert.notEqual(threadActionBusyKey("thr_1", "stop"), threadActionBusyKey("thr_1", "resolve"));
  assert.equal(threadActionBusyKey("thr_1", "stop"), "thread-action:stop:thr_1");
});

test("v0.12 GUI static gate: thread views never call Server.RpcAsync directly", () => {
  for (const file of ["thread-detail.ts", "thread-list.ts", "thread-cards.ts"]) {
    const source = readGuiFile(file);
    assert.equal(source.includes("RpcAsync"), false, `${file} must route RPC through rpc-actions-*`);
  }
});

test("v0.12 GUI static gate: timeline error renders with Reintentar and suppress archived hint", () => {
  const detail = readGuiFile("thread-detail.ts");
  const body = extractFunctionBody(detail, "renderThreadDetail");
  assert.match(body, /timeline\.error/);
  assert.match(body, /detail\.conversationLoadFailed/);
  assert.match(body, /detail\.retry/);
  assert.match(body, /onRetryTimeline/);
  assert.match(detail, /timeline\.sessionMissing && !timeline\.error/);
  assert.match(body, /onStopThread/);
  assert.match(body, /onResolveThread/);
  assert.match(body, /onReopenThread/);
});

test("v0.12 GUI static gate: quick actions are guarded, routed and surface replied:false as error", () => {
  const actions = readGuiFile("rpc-actions-threads.ts");
  const stopBody = extractFunctionBody(actions, "handleStopThread");
  assert.match(stopBody, /runThreadQuickAction/);
  assert.match(stopBody, /reportRpcFailure/);
  const runner = extractFunctionBody(actions, "runThreadQuickAction");
  assert.match(runner, /pendingPermissionBusy\.has/);
  assert.match(runner, /pendingPermissionBusy\.add/);
  assert.match(extractFunctionBody(actions, "handleResolveThread"), /reportRpcFailure/);
  assert.match(extractFunctionBody(actions, "handleReopenThread"), /reportRpcFailure/);
  assert.match(extractFunctionBody(actions, "handleSnoozeThread"), /runThreadQuickAction/);
  assert.match(extractFunctionBody(actions, "handleUnsnoozeThread"), /runThreadQuickAction/);

  const permissionBody = extractFunctionBody(actions, "handleReplyPermission");
  assert.match(permissionBody, /repliedFalseErrorMessage/);
  assert.match(permissionBody, /toastError\(repliedFailure\)/);
  const formBody = extractFunctionBody(actions, "handleReplyForm");
  assert.match(formBody, /repliedFalseErrorMessage/);
  assert.match(formBody, /toastError\(repliedFailure\)/);

  assert.equal(actions.includes("toastError(res.error ??"), false);
  const list = readGuiFile("thread-list.ts");
  assert.match(list, /onStopThread/);
  assert.match(list, /onResolveThread/);
  assert.match(list, /onReopenThread/);
  assert.match(list, /threadActionBusyKey/);
});

test("v0.12 GUI static gate: destructive actions confirm before mutating", () => {
  const threadActions = readGuiFile("rpc-actions-threads.ts");
  assert.match(extractFunctionBody(threadActions, "handleRemoveContextItem"), /ConfirmAsync/);
  assert.match(extractFunctionBody(threadActions, "handleCleanupIdle"), /ConfirmAsync/);
  assert.match(extractFunctionBody(threadActions, "handleDeleteResolved"), /ConfirmAsync/);

  const settingsActions = readGuiFile("rpc-actions-settings.ts");
  const deleteMemoryBody = extractFunctionBody(settingsActions, "handleDeleteMemory");
  assert.match(deleteMemoryBody, /ConfirmAsync/);
  assert.match(deleteMemoryBody, /destructive: true/);
  const archiveBody = extractFunctionBody(settingsActions, "handleArchiveProject");
  assert.match(archiveBody, /destructive: true/);
  const restartBody = extractFunctionBody(settingsActions, "handleRestartCoordinator");
  assert.match(restartBody, /restartingCoordinator/);

  const suggestionActions = readGuiFile("rpc-actions-suggestions.ts");
  assert.match(extractFunctionBody(suggestionActions, "dismissAllSuggestedThreads"), /ConfirmAsync/);
  assert.match(extractFunctionBody(suggestionActions, "dismissSetupRecommendations"), /ConfirmAsync/);
});

test("v0.12 GUI static gate: settings save model is coherent", () => {
  const settingsActions = readGuiFile("rpc-actions-settings.ts");
  const saveBody = extractFunctionBody(settingsActions, "handleSaveProjectSettings");
  assert.match(saveBody, /icon,\s*color/);
  assert.equal(saveBody.includes("res.status === 400"), false, "no silent field-dropping retries");
  assert.match(saveBody, /reportRpcFailure/);
  assert.match(saveBody, /instructionsLimitError/);
  assert.equal(settingsActions.includes("...(color ? { color } : {})"), false);

  const patchBody = extractFunctionBody(settingsActions, "applyProjectSettingPatch");
  assert.match(patchBody, /"updateProject"/);
  assert.match(patchBody, /reportRpcFailure/);
  assert.match(patchBody, /syncSettingsFieldsFromProject/);

  const settings = readGuiFile("settings.ts");
  assert.match(settings, /isSettingsDraftDirty/);
  assert.match(settings, /applyPatch\(\{ pinned:/);
  assert.match(settings, /applyPatch\(\{ paused:/);
  assert.match(settings, /applyPatch\(\{ notifications:/);
  assert.match(settings, /applyPatch\(\{ color: settingsColor === color \? "" : color \}\)/);
  assert.match(settings, /settings\.unsavedChanges/);
  assert.match(settings, /settings\.discardChangesTitle/);
  assert.match(settings, /ConfirmAsync/);
  assert.match(settings, /formatInstructionsCounter/);
  assert.match(settings, /isInstructionsOverLimit/);
  assert.equal(settings.includes("Pausar proyecto"), false);
  assert.equal(settings.includes("Reiniciar Claude"), false);

  const dialogs = readGuiFile("dialogs.ts");
  assert.match(dialogs, /formatInstructionsCounter/);
  assert.match(dialogs, /isInstructionsOverLimit/);
  assert.match(dialogs, /instructionsLimitError/);
  assert.equal(dialogs.includes("res.status === 400"), false);
});

test("v0.12 GUI static gate: notifications gate on the opened project and use FocusChanged", () => {
  const initSource = readGuiFile("init.ts");
  assert.match(initSource, /FocusChanged/);
  assert.match(initSource, /createDesktopNotifier/);
  assert.equal(initSource.includes("level === \"off\" || state.windowVisible"), false);
  assert.equal(initSource.includes("if (state.windowVisible) return;"), false);

  const notifier = readGuiFile("desktop-notifications.ts");
  assert.match(notifier, /shouldSuppressDesktopNotification/);
  const silenceBody = extractFunctionBody(notifier, "shouldSilence");
  assert.match(silenceBody, /openProjectID:/);
  assert.match(silenceBody, /windowFocused: isWindowFocused\(\)/);
  const publishedBody = extractFunctionBody(notifier, "notifyCoordinatorPublished");
  assert.match(publishedBody, /shouldSilence\(snap\.project\.id\)/);
  const transitionBody = extractFunctionBody(notifier, "notifyThreadTransition");
  assert.match(transitionBody, /shouldSilence\(projectID\)/);
});

test("[settings] un campo sin tocar sigue al proyecto y uno editado se conserva", () => {
  assert.equal(rebaseDraftField("a/viejo", "a/viejo", "b/nuevo"), "b/nuevo");
  assert.equal(rebaseDraftField(" a/viejo ", "a/viejo", "b/nuevo"), "b/nuevo");
  assert.equal(rebaseDraftField("c/mio", "a/viejo", "b/nuevo"), "c/mio");
  assert.equal(rebaseDraftField("", "", "b/nuevo"), "b/nuevo");
});
