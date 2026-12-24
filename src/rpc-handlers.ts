import crypto from "node:crypto";
import fs from "node:fs/promises";
import type { Plugin } from "@opencode/plugin";
import { hasDependencyCycle } from "./fsm.ts";
import { buildPendingFormInfo, normalizeOptionalText } from "./forms.ts";
import { buildProjectHandoffMarkdown } from "./handoff.ts";
import { COORDINATOR_AGENT_ID } from "./prompts.ts";
import { stripUndefinedJson } from "./rpc-sanitize.ts";
import { ProjectsRpc } from "./rpc.ts";
import { resolveSafeArtifactPath } from "./security.ts";
import {
  createGitWorktree,
  formatModelRef,
  makeId,
  parseModelRef,
  parseModelTier,
  parseThreadStatus,
  prop,
  readBool,
  readNumber,
  readString,
  readStringArray,
  shortPath,
  slugify,
} from "./server-helpers.ts";
import { buildActiveStep, extractTimelineAndTodos } from "./server-timeline.ts";
import { aggregateProjectUsage } from "./server-usage.ts";
import type { ProjectStore } from "./store.ts";
import type { CleanupThreadsParams, SpawnThreadParams } from "./tools.ts";
import type {
  ContextItem,
  ModelSelection,
  ModelTier,
  PendingFormInfo,
  PendingPermissionInfo,
  ProjectAutomationInfo,
  ProjectModelTiers,
  ProjectRecord,
  ProjectSnapshot,
  ThreadRecord,
  TokenCostSummary,
  WorkspaceOverview,
} from "./types.ts";

const MAX_ARTIFACT_BYTES = 65536;

export interface ProjectsRpcDeps {
  readonly locationDirectory: string;
  readonly store: ProjectStore;
  readonly nowMs: () => number;
  readonly session: Pick<
    Plugin.Context["session"],
    "get" | "switchAgent" | "switchModel" | "synthetic" | "interrupt" | "update" | "context"
  > &
    Partial<Pick<Plugin.Context["session"], "move">> & {
      readonly form: Pick<Plugin.Context["session"]["form"], "list" | "get" | "reply">;
    };
  readonly permission: Pick<Plugin.Context["permission"], "list" | "reply">;
  readonly automationDelete?: Plugin.Context["experimental"]["automation"]["delete"];
  readonly createProject: (input: {
    name: string;
    goal?: string;
    directory?: string;
    instructions?: string;
    pinned?: boolean;
    icon?: string;
    color?: string;
  }) => Promise<ProjectSnapshot>;
  readonly spawnThread: (input: SpawnThreadParams) => Promise<ThreadRecord | undefined>;
  readonly deliverMessageToThread: (
    threadID: string,
    message: string,
    workingSubtitle: string,
  ) => Promise<ThreadRecord | undefined>;
  readonly cleanupThreads: (
    input: CleanupThreadsParams,
  ) => Promise<{ affected: number; threadIDs: string[] } | undefined>;
  readonly snoozeThread: (input: {
    threadID: string;
    durationMinutes: number;
    note?: string;
  }) => Promise<ThreadRecord | undefined>;
  readonly unsnoozeThread: (threadID: string) => Promise<ThreadRecord | undefined>;
  readonly buildWorkspaceOverview: () => Promise<WorkspaceOverview>;
  readonly listProjectAutomations: (
    project: ProjectRecord,
  ) => Promise<{ automations: ProjectAutomationInfo[]; supported: boolean }>;
  readonly createProjectAutomation: (input: {
    project: ProjectRecord;
    name: string;
    prompt: string;
    schedule: string;
  }) => Promise<ProjectAutomationInfo>;
  readonly refreshProjectPrStatus: (
    projectID: string,
    threadID?: string,
  ) => Promise<{ updated: number; threads: ThreadRecord[] } | undefined>;
  readonly summarizeContextUsage: (
    messages: Awaited<ReturnType<Plugin.Context["session"]["context"]>>,
  ) => TokenCostSummary;
  readonly syncCoordinatorContext: (projectID: string) => Promise<void>;
  readonly syncWorkerContext: (project: ProjectRecord, thread: ThreadRecord) => Promise<void>;
  readonly emitChange: (
    projectID: string,
    reason: string,
    threadID?: string,
    threadPatch?: ThreadRecord | Record<string, unknown>,
  ) => Promise<void>;
  readonly clearCollisionsWithThread: (
    projectID: string,
    finishedThreadIDs: readonly string[],
  ) => Promise<void>;
  readonly drainProjectQueue: (projectID: string) => Promise<ThreadRecord[]>;
  readonly markTurnStarted: (threadID: string, timestamp?: number) => void;
  readonly setStepStartedAt: (threadID: string, timestamp: number) => void;
  readonly getStepStartedAt: (threadID: string) => number | undefined;
}

function toModelSelection(value: string): ModelSelection | undefined {
  const parsed = parseModelRef(value);
  if (!parsed) return undefined;
  return parsed.variant
    ? { providerID: parsed.providerID, modelID: parsed.id, variant: parsed.variant }
    : { providerID: parsed.providerID, modelID: parsed.id };
}

function mergeProjectModelTiers(
  current: ProjectModelTiers | undefined,
  raw: unknown,
): ProjectModelTiers | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return current;
  const resolveTier = (tier: ModelTier): ModelSelection | undefined => {
    const val = readString(raw, tier);
    const existing = current?.[tier];
    if (val === undefined) return existing;
    if (val.trim() === "") return undefined;
    return toModelSelection(val) ?? existing;
  };
  const fast = resolveTier("fast");
  const standard = resolveTier("standard");
  const heavy = resolveTier("heavy");
  const next: ProjectModelTiers = {
    ...(fast ? { fast } : {}),
    ...(standard ? { standard } : {}),
    ...(heavy ? { heavy } : {}),
  };
  return next.fast || next.standard || next.heavy ? next : undefined;
}

function parseContextKind(value: string | undefined): ContextItem["kind"] | undefined {
  switch (value?.trim()) {
    case "repo":
    case "folder":
    case "file":
    case "url":
      return value.trim() === "repo"
        ? "repo"
        : value.trim() === "folder"
          ? "folder"
          : value.trim() === "file"
            ? "file"
            : "url";
    default:
      return undefined;
  }
}

function parsePermissionDecision(
  value: string | undefined,
): "once" | "always" | "reject" | undefined {
  switch (value) {
    case "once":
    case "always":
    case "reject":
      return value;
    default:
      return undefined;
  }
}

function parseFormAnswer(
  value: unknown,
): Record<string, string | number | boolean | readonly string[]> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const result: Record<string, string | number | boolean | readonly string[]> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
      result[key] = entry;
    } else if (Array.isArray(entry) && entry.every((item): item is string => typeof item === "string")) {
      result[key] = entry;
    } else {
      return undefined;
    }
  }
  return result;
}

function wrapSanitizedRpcMethod(fn: Function): Function {
  return async function (this: unknown, input: unknown, context: unknown): Promise<unknown> {
    const returnedErrors = new WeakSet<object>();
    let effectiveContext = context;
    if (typeof context === "object" && context !== null) {
      const rawError = Reflect.get(context, "error");
      if (typeof rawError === "function") {
        const wrappedError = new Proxy(rawError, {
          apply(target, thisArg, argArray) {
            const sanitizedArgs =
              argArray.length >= 3 && argArray[2] !== undefined
                ? [argArray[0], argArray[1], stripUndefinedJson(argArray[2]), ...argArray.slice(3)]
                : argArray;
            const err: unknown = Reflect.apply(target, thisArg, sanitizedArgs);
            if (typeof err === "object" && err !== null) {
              returnedErrors.add(err);
            }
            return err;
          },
        });
        effectiveContext = new Proxy(context, {
          get(target, propKey, receiver) {
            if (propKey === "error") return wrappedError;
            return Reflect.get(target, propKey, receiver);
          },
        });
      }
    }
    const result: unknown = await Reflect.apply(fn, this, [input, effectiveContext]);
    if (typeof result === "object" && result !== null && returnedErrors.has(result)) {
      return result;
    }
    return stripUndefinedJson(result);
  };
}

function wrapSanitizedRpcHandlers<THandlers extends object>(handlers: THandlers): THandlers {
  const wrappedCache = new Map<PropertyKey, Function>();
  const getWrapped = (propKey: PropertyKey, value: unknown): unknown => {
    if (typeof value !== "function") return value;
    const cached = wrappedCache.get(propKey);
    if (cached) return cached;
    const wrapped = wrapSanitizedRpcMethod(value);
    wrappedCache.set(propKey, wrapped);
    return wrapped;
  };
  return new Proxy(handlers, {
    get(target, propKey, receiver) {
      return getWrapped(propKey, Reflect.get(target, propKey, receiver));
    },
    getOwnPropertyDescriptor(target, propKey) {
      const desc = Reflect.getOwnPropertyDescriptor(target, propKey);
      if (!desc || !("value" in desc)) return desc;
      return { ...desc, value: getWrapped(propKey, desc.value) };
    },
  });
}

function parsePositiveIntOption(raw: number | undefined, current: number | undefined): number | undefined {
  if (raw === undefined) return current;
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
}

export function registerProjectsRpc(
  rpc: Pick<Plugin.Context["rpc"], "register">,
  deps: ProjectsRpcDeps,
) {
  const { store, nowMs } = deps;

  return rpc.register(
    ProjectsRpc,
    wrapSanitizedRpcHandlers({
      listProjects: async () => {
        const projects = await store.listSummaries();
        return { projects: projects.map((item) => ({ ...item })) };
      },
      getProject: async (rawInput) => {
        let projectID = readString(rawInput, "projectID");
        const sessionID = readString(rawInput, "sessionID");
        if (!projectID && sessionID) {
          const project = await store.findProjectBySession(sessionID);
          projectID = project?.id;
        }
        if (!projectID) return { snapshot: null };
        const snapshot = await store.getSnapshot(projectID);
        return { snapshot: snapshot ? { ...snapshot } : null };
      },
      createProject: async (rawInput, context) => {
        const name = readString(rawInput, "name");
        if (!name?.trim()) {
          return context.error("invalid_input", "Project name is required", { reason: "empty_name" });
        }
        const snapshot = await deps.createProject({
          name,
          goal: readString(rawInput, "goal"),
          directory: readString(rawInput, "directory"),
          instructions: readString(rawInput, "instructions"),
          pinned: readBool(rawInput, "pinned"),
          icon: normalizeOptionalText(readString(rawInput, "icon")),
          color: normalizeOptionalText(readString(rawInput, "color")),
        });
        return { snapshot: { ...snapshot } };
      },
      updateProject: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const name = readString(rawInput, "name");
        const goal = readString(rawInput, "goal");
        const instructions = readString(rawInput, "instructions");
        const pinned = readBool(rawInput, "pinned");
        const paused = readBool(rawInput, "paused");
        const coordinatorModelInput = readString(rawInput, "coordinatorModel");
        const threadModelInput = readString(rawInput, "threadModel");
        const rawModelTiers = prop(rawInput, "modelTiers");
        const allowCrossProjectMessaging = readBool(rawInput, "allowCrossProjectMessaging");
        const maxConcurrentRaw = readNumber(rawInput, "maxConcurrentThreads");
        const verifyCommandInput = readString(rawInput, "verifyCommand");
        const verifyTimeoutRaw = readNumber(rawInput, "verifyTimeoutMs");
        const autoFixCi = readBool(rawInput, "autoFixCi");
        const autoEscalateTier = readBool(rawInput, "autoEscalateTier");
        const iconInput = readString(rawInput, "icon");
        const colorInput = readString(rawInput, "color");

        const resolveModelOpt = (
          inputVal: string | undefined,
          current: ModelSelection | undefined,
        ): ModelSelection | undefined => {
          if (inputVal === undefined) return current;
          if (inputVal.trim() === "") return undefined;
          return toModelSelection(inputVal) ?? current;
        };

        const updated = await store.mutateProject(projectID, (project) => ({
          ...project,
          name: name !== undefined ? name.trim() || project.name : project.name,
          goal: goal !== undefined ? goal.trim() : project.goal,
          instructions: instructions !== undefined ? instructions.trim() : project.instructions,
          pinned: pinned ?? project.pinned,
          paused: paused ?? project.paused,
          icon: iconInput === undefined ? project.icon : normalizeOptionalText(iconInput),
          color: colorInput === undefined ? project.color : normalizeOptionalText(colorInput),
          maxConcurrentThreads: parsePositiveIntOption(maxConcurrentRaw, project.maxConcurrentThreads),
          coordinatorModel: resolveModelOpt(coordinatorModelInput, project.coordinatorModel),
          threadModel: resolveModelOpt(threadModelInput, project.threadModel),
          modelTiers:
            rawModelTiers === undefined
              ? project.modelTiers
              : mergeProjectModelTiers(project.modelTiers, rawModelTiers),
          allowCrossProjectMessaging:
            allowCrossProjectMessaging !== undefined
              ? allowCrossProjectMessaging
              : project.allowCrossProjectMessaging,
          verifyCommand:
            verifyCommandInput === undefined
              ? project.verifyCommand
              : verifyCommandInput.trim() || undefined,
          verifyTimeoutMs: parsePositiveIntOption(verifyTimeoutRaw, project.verifyTimeoutMs),
          autoFixCi: autoFixCi !== undefined ? autoFixCi : project.autoFixCi,
          autoEscalateTier:
            autoEscalateTier !== undefined ? autoEscalateTier : project.autoEscalateTier,
          updatedAt: nowMs(),
        }));
        if (!updated) {
          return context.error("not_found", "Project not found", { projectID });
        }

        if (coordinatorModelInput !== undefined && coordinatorModelInput.trim() !== "") {
          const parsedCoordModel = parseModelRef(coordinatorModelInput);
          if (parsedCoordModel) {
            try {
              await deps.session.switchModel({
                sessionID: updated.coordinatorSessionID,
                model: parsedCoordModel,
              });
            } catch {
              // Ignore if coordinator session is unavailable.
            }
          }
        }

        await deps.syncCoordinatorContext(updated.id);
        await deps.emitChange(updated.id, "project_updated");
        if (maxConcurrentRaw !== undefined || paused === false) {
          await deps.drainProjectQueue(updated.id);
        }
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID: updated.id });
        }
        return { snapshot: { ...snapshot } };
      },
      deleteProject: async (rawInput) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const existing = await store.getProject(projectID);
        if (!existing) return { deleted: false };
        await store.deleteProject(projectID);
        await deps.emitChange(projectID, "project_deleted");
        return { deleted: true };
      },
      spawnThread: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const title = readString(rawInput, "title") ?? "";
        const prompt = readString(rawInput, "prompt") ?? "";
        const thread = await deps.spawnThread({
          projectID,
          title,
          prompt,
          isolate: readBool(rawInput, "isolate"),
          branch: readString(rawInput, "branch"),
          model: readString(rawInput, "model"),
          tier: parseModelTier(readString(rawInput, "tier")),
          dependsOn: readStringArray(rawInput, "dependsOn"),
        });
        if (!thread) {
          return context.error("not_found", "Project not found", { projectID });
        }
        return { thread: { ...thread } };
      },
      sendToThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const message = readString(rawInput, "message") ?? "";
        const updated = await deps.deliverMessageToThread(threadID, message, "Recibiendo mensaje");
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        return { thread: { ...updated } };
      },
      stopThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        let interrupted = false;
        if (thread.sessionID) {
          try {
            const res = await deps.session.interrupt({ sessionID: thread.sessionID, resume: false });
            interrupted = res.interrupted;
          } catch {
            // Session may no longer exist; still mark thread idle cleanly.
          }
        }
        const updated = await store.mutateThread(threadID, (current) => ({
          ...current,
          status: "idle",
          subtitle: "Detenido",
          waitingReason: undefined,
          snoozedUntil: undefined,
          snoozeNote: undefined,
          rateLimitedUntil: undefined,
          updatedAt: nowMs(),
        }));
        if (updated) {
          await deps.clearCollisionsWithThread(updated.projectID, [updated.id]);
          await deps.syncCoordinatorContext(updated.projectID);
          await deps.emitChange(updated.projectID, "thread_stopped", updated.id, updated);
          await deps.drainProjectQueue(updated.projectID);
        }
        return { interrupted };
      },
      setThreadStatus: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const requestedStatus = parseThreadStatus(readString(rawInput, "status"));
        const subtitle = readString(rawInput, "subtitle");
        const updated = await store.mutateThread(threadID, (current) => {
          const status = requestedStatus ?? current.status;
          return {
            ...current,
            status,
            subtitle: subtitle?.trim() || current.subtitle,
            waitingReason: status === "waiting_on_you" ? current.waitingReason : undefined,
            ...(status !== "snoozed" ? { snoozedUntil: undefined, snoozeNote: undefined } : {}),
            ...(status !== "working" ? { rateLimitedUntil: undefined } : {}),
            updatedAt: nowMs(),
          };
        });
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        if (updated.status === "working") {
          deps.setStepStartedAt(updated.id, updated.updatedAt);
        } else {
          await deps.clearCollisionsWithThread(updated.projectID, [updated.id]);
        }
        await deps.syncCoordinatorContext(updated.projectID);
        await deps.emitChange(updated.projectID, "thread_status_changed", updated.id, updated);
        if (updated.status !== "working") {
          await deps.drainProjectQueue(updated.projectID);
        }
        return { thread: { ...updated } };
      },
      setThreadModel: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const rawModel = readString(rawInput, "model") ?? "";
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }

        const trimmed = rawModel.trim();
        if (!trimmed) {
          const cleared = await store.mutateThread(thread.id, (current) => ({
            ...current,
            model: undefined,
            updatedAt: nowMs(),
          }));
          if (!cleared) {
            return context.error("not_found", "Thread not found", { threadID });
          }
          await deps.syncCoordinatorContext(cleared.projectID);
          await deps.emitChange(cleared.projectID, "thread_model_changed", cleared.id, cleared);
          return { thread: { ...cleared }, model: null };
        }

        const parsed = parseModelRef(trimmed);
        if (!parsed) {
          return context.error(
            "invalid_input",
            "Invalid model reference; expected providerID/modelID or providerID/modelID#variant",
            { reason: "invalid_model_ref" },
          );
        }

        const canonicalModel = formatModelRef(parsed) ?? trimmed;
        if (thread.sessionID) {
          try {
            await deps.session.switchModel({ sessionID: thread.sessionID, model: parsed });
          } catch {
            // Persist model selection on the thread even if session switch fails.
          }
        }

        const updated = await store.mutateThread(thread.id, (current) => ({
          ...current,
          model: canonicalModel,
          updatedAt: nowMs(),
        }));
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        await deps.syncCoordinatorContext(updated.projectID);
        await deps.emitChange(updated.projectID, "thread_model_changed", updated.id, updated);
        return { thread: { ...updated }, model: canonicalModel };
      },
      writeMemory: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const key = readString(rawInput, "key") ?? "";
        const content = readString(rawInput, "content") ?? "";
        const updated = await store.upsertMemory(projectID, {
          key: key.trim(),
          content: content.trim(),
          updatedAt: nowMs(),
        });
        if (!updated) return context.error("not_found", "Project not found", { projectID });
        await deps.syncCoordinatorContext(updated.id);
        await deps.emitChange(updated.id, "memory_updated");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) return context.error("not_found", "Project not found", { projectID: updated.id });
        return { snapshot: { ...snapshot } };
      },
      deleteMemory: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const key = readString(rawInput, "key") ?? "";
        const updated = await store.removeMemory(projectID, key);
        if (!updated) return context.error("not_found", "Project not found", { projectID });
        await deps.syncCoordinatorContext(updated.id);
        await deps.emitChange(updated.id, "memory_updated");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) return context.error("not_found", "Project not found", { projectID: updated.id });
        return { snapshot: { ...snapshot } };
      },
      getThreadTimeline: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }

        const rawLimit = readNumber(rawInput, "limit");
        const safeRawLimit = rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : 20;
        const limit = Math.max(1, Math.min(100, Math.floor(safeRawLimit)));

        let sessionInfo: Awaited<ReturnType<Plugin.Context["session"]["get"]>> | undefined;
        let sessionMissing = !thread.sessionID;
        if (!sessionMissing) {
          try {
            sessionInfo = await deps.session.get({ sessionID: thread.sessionID });
          } catch {
            sessionMissing = true;
          }
        }

        if (sessionMissing) {
          return {
            thread: { ...thread },
            messages: [],
            todos: [],
            activeStep: null,
            pendingPermissions: [],
            pendingForms: [],
            model: thread.model ?? null,
            sessionMissing: true,
          };
        }

        const [contextMessages, permissionList, formList] = await Promise.all([
          deps.session.context({ sessionID: thread.sessionID }).catch(() => []),
          deps.permission.list({ sessionID: thread.sessionID }).catch(() => []),
          deps.session.form.list({ sessionID: thread.sessionID }).catch(() => []),
        ]);

        const extracted = extractTimelineAndTodos(contextMessages);
        const pendingPermissions: PendingPermissionInfo[] = permissionList.map((req) => ({
          requestID: req.id,
          action: req.action,
          resources: [...req.resources],
          ...(req.message !== undefined ? { message: req.message } : {}),
        }));
        const pendingForms: PendingFormInfo[] = await Promise.all(
          formList.map(async (form) => {
            const inlineFields = prop(form, "fields");
            if (Array.isArray(inlineFields) && inlineFields.length > 0) {
              return buildPendingFormInfo(form.id, form.title, inlineFields);
            }
            try {
              const detail = await deps.session.form.get({
                sessionID: thread.sessionID,
                formID: form.id,
              });
              return buildPendingFormInfo(form.id, form.title, prop(detail, "fields"));
            } catch {
              return { formID: form.id, title: form.title };
            }
          }),
        );
        const activeStep = buildActiveStep(thread, deps.getStepStartedAt(thread.id));
        const model =
          formatModelRef(sessionInfo?.model) ?? extracted.latestModel ?? thread.model ?? null;

        return {
          thread: { ...thread },
          messages: extracted.messages.slice(-limit).map((item) => ({ ...item })),
          todos: extracted.todos.map((item) => ({ ...item })),
          activeStep: activeStep ? { ...activeStep } : null,
          pendingPermissions: pendingPermissions.map((item) => ({ ...item })),
          pendingForms: pendingForms.map((item) => ({ ...item })),
          model,
          sessionMissing: false,
        };
      },
      replyPermission: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const requestID = readString(rawInput, "requestID") ?? "";
        const decision = parsePermissionDecision(readString(rawInput, "decision"));
        const message = readString(rawInput, "message");
        if (!requestID.trim() || !decision) {
          return context.error("invalid_input", "requestID and valid decision are required", {
            reason: "invalid_permission_reply",
          });
        }
        const thread = await store.getThread(threadID);
        if (!thread) return context.error("not_found", "Thread not found", { threadID });

        try {
          await deps.permission.reply({
            sessionID: thread.sessionID,
            requestID,
            decision,
            ...(message !== undefined ? { message } : {}),
          });
        } catch {
          return { replied: false };
        }

        const now = nowMs();
        const updated = await store.mutateThread(thread.id, (current) => {
          if (current.status !== "waiting_on_you") return undefined;
          return {
            ...current,
            status: "working",
            waitingReason: undefined,
            subtitle: "Permiso respondido",
            updatedAt: now,
          };
        });
        if (updated) {
          deps.markTurnStarted(updated.id, now);
          await deps.syncCoordinatorContext(updated.projectID);
          await deps.emitChange(updated.projectID, "permission_replied", updated.id, updated);
        }
        return { replied: true };
      },
      replyForm: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const formID = readString(rawInput, "formID") ?? "";
        const rawAnswer = prop(rawInput, "answer");
        if (!formID.trim()) {
          return context.error("invalid_input", "formID is required", { reason: "empty_form_id" });
        }
        const thread = await store.getThread(threadID);
        if (!thread) return context.error("not_found", "Thread not found", { threadID });

        let answer = parseFormAnswer(rawAnswer);
        if (!answer && typeof rawAnswer === "string") {
          try {
            const detail = await deps.session.form.get({ sessionID: thread.sessionID, formID });
            const firstField = detail.fields[0];
            if (firstField) answer = { [firstField.key]: rawAnswer };
          } catch {
            return { replied: false };
          }
        }
        if (!answer) {
          return context.error("invalid_input", "answer must be a valid form answer object", {
            reason: "invalid_answer",
          });
        }

        try {
          await deps.session.form.reply({ sessionID: thread.sessionID, formID, answer });
        } catch {
          return { replied: false };
        }

        const now = nowMs();
        const updated = await store.mutateThread(thread.id, (current) => {
          if (current.status !== "waiting_on_you") return undefined;
          return {
            ...current,
            status: "working",
            waitingReason: undefined,
            subtitle: "Formulario respondido",
            updatedAt: now,
          };
        });
        if (updated) {
          deps.markTurnStarted(updated.id, now);
          await deps.syncCoordinatorContext(updated.projectID);
          await deps.emitChange(updated.projectID, "form_replied", updated.id, updated);
        }
        return { replied: true };
      },
      adoptSession: async (rawInput, context) => {
        const sessionID = readString(rawInput, "sessionID")?.trim() ?? "";
        const name = readString(rawInput, "name")?.trim() ?? "";
        if (!sessionID || !name) {
          return context.error("invalid_input", "sessionID and name are required", {
            reason: "missing_required_fields",
          });
        }

        const existingProject = await store.findProjectBySession(sessionID);
        if (existingProject) {
          if (existingProject.coordinatorSessionID === sessionID) {
            const existingSnap = await store.getSnapshot(existingProject.id);
            if (existingSnap) return { snapshot: { ...existingSnap } };
          }
          return context.error("invalid_input", "Session already belongs to a project", {
            reason: "session_already_in_project",
          });
        }

        let sessionInfo;
        try {
          sessionInfo = await deps.session.get({ sessionID });
        } catch {
          return context.error("not_found", "Session not found", { sessionID });
        }

        const directory =
          readString(rawInput, "directory")?.trim() ||
          sessionInfo.location.directory ||
          deps.locationDirectory;
        try {
          await deps.session.switchAgent({ sessionID, agent: COORDINATOR_AGENT_ID });
        } catch {
          // Ignore if agent switch fails.
        }
        try {
          await deps.session.update({
            sessionID,
            title: name,
            metadata: {
              ...(sessionInfo.metadata ?? {}),
              source: "opencode-projects",
              role: "coordinator",
            },
          });
        } catch {
          // Ignore if session metadata update fails.
        }

        const now = nowMs();
        const project: ProjectRecord = {
          id: makeId("proj"),
          name,
          goal: readString(rawInput, "goal")?.trim() ?? "",
          directory,
          coordinatorSessionID: sessionID,
          instructions: readString(rawInput, "instructions")?.trim() ?? "",
          pinned: true,
          paused: false,
          contextItems: [
            {
              id: makeId("ctx"),
              kind: "repo",
              label: shortPath(directory),
              target: directory,
              addedAt: now,
            },
          ],
          memory: [],
          artifacts: [],
          createdAt: now,
          updatedAt: now,
        };

        await store.saveProject(project);
        await deps.syncCoordinatorContext(project.id);
        await deps.emitChange(project.id, "project_adopted");
        const threads: ThreadRecord[] = [];
        return { snapshot: { project, threads } };
      },
      cleanupThreads: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const rawMode = readString(rawInput, "mode");
        const result = await deps.cleanupThreads({
          projectID,
          statuses: readStringArray(rawInput, "statuses"),
          mode: rawMode === "delete" ? "delete" : "resolve",
          olderThanHours: readNumber(rawInput, "olderThanHours"),
          removeSessions: readBool(rawInput, "removeSessions"),
        });
        if (!result) return context.error("not_found", "Project not found", { projectID });
        return result;
      },
      getProjectUsage: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const snapshot = await store.getSnapshot(projectID);
        if (!snapshot) return context.error("not_found", "Project not found", { projectID });

        const readSessionUsage = async (
          sessionID: string,
          fallback?: TokenCostSummary,
        ): Promise<TokenCostSummary> => {
          try {
            const messages = await deps.session.context({ sessionID });
            return deps.summarizeContextUsage(messages);
          } catch {
            return fallback ?? { inputTokens: 0, outputTokens: 0, costUsd: 0 };
          }
        };

        const coordinator = await readSessionUsage(snapshot.project.coordinatorSessionID);
        const threadInputs = await Promise.all(
          snapshot.threads.map(async (thread) => ({
            threadID: thread.id,
            title: thread.title,
            model: thread.model ?? null,
            usage: await readSessionUsage(thread.sessionID, thread.usage),
          })),
        );
        return aggregateProjectUsage({
          projectID: snapshot.project.id,
          coordinator,
          threads: threadInputs,
        });
      },
      addContextItem: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const kind = parseContextKind(readString(rawInput, "kind"));
        const label = readString(rawInput, "label")?.trim() ?? "";
        const target = readString(rawInput, "target")?.trim() ?? "";
        if (!kind || !label || !target) {
          return context.error("invalid_input", "kind, label, and target are required", {
            reason: "invalid_context_item",
          });
        }
        const updated = await store.addContextItem(projectID, {
          id: makeId("ctx"),
          kind,
          label,
          target,
          addedAt: nowMs(),
        });
        if (!updated) return context.error("not_found", "Project not found", { projectID });
        await deps.syncCoordinatorContext(updated.id);
        await deps.emitChange(updated.id, "context_item_added");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) return context.error("not_found", "Project not found", { projectID: updated.id });
        return { snapshot: { ...snapshot } };
      },
      removeContextItem: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const itemID = readString(rawInput, "itemID")?.trim() ?? "";
        const updated = await store.removeContextItem(projectID, itemID);
        if (!updated) return context.error("not_found", "Project not found", { projectID });
        await deps.syncCoordinatorContext(updated.id);
        await deps.emitChange(updated.id, "context_item_removed");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) return context.error("not_found", "Project not found", { projectID: updated.id });
        return { snapshot: { ...snapshot } };
      },
      listAutomations: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const project = await store.getProject(projectID);
        if (!project) return context.error("not_found", "Project not found", { projectID });
        const result = await deps.listProjectAutomations(project);
        return {
          automations: result.automations.map((item) => ({ ...item })),
          supported: result.supported,
        };
      },
      createAutomation: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const project = await store.getProject(projectID);
        if (!project) return context.error("not_found", "Project not found", { projectID });
        const name = readString(rawInput, "name")?.trim() ?? "";
        const prompt = readString(rawInput, "prompt")?.trim() ?? "";
        const schedule = readString(rawInput, "schedule")?.trim() ?? "";
        if (!name || !prompt || !schedule) {
          return context.error("invalid_input", "name, prompt, and schedule are required", {
            reason: "missing_required_fields",
          });
        }
        try {
          const automation = await deps.createProjectAutomation({ project, name, prompt, schedule });
          return { automation: { ...automation } };
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return context.error("unavailable", reason, { reason: "automation_create_failed" });
        }
      },
      deleteAutomation: async (rawInput) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const automationID = readString(rawInput, "automationID")?.trim() ?? "";
        if (!deps.automationDelete || !automationID) return { deleted: false };
        try {
          await deps.automationDelete({ automationID });
          if (projectID) await deps.emitChange(projectID, "automation_deleted");
          return { deleted: true };
        } catch {
          return { deleted: false };
        }
      },
      refreshPrStatus: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const threadID = readString(rawInput, "threadID")?.trim() || undefined;
        const result = await deps.refreshProjectPrStatus(projectID, threadID);
        if (!result) return context.error("not_found", "Project not found", { projectID });
        return result;
      },
      moveSessionToProject: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID")?.trim() ?? "";
        const sessionID = readString(rawInput, "sessionID")?.trim() ?? "";
        const requestedTitle = readString(rawInput, "title")?.trim();
        if (!projectID || !sessionID) {
          return context.error("invalid_input", "projectID and sessionID are required", {
            reason: "missing_required_fields",
          });
        }
        const project = await store.getProject(projectID);
        if (!project) return context.error("not_found", "Project not found", { projectID });
        if (project.coordinatorSessionID === sessionID) {
          return context.error("invalid_input", "Session is already this project's coordinator", {
            reason: "session_is_coordinator",
          });
        }

        const existingThread = await store.findThreadBySession(sessionID);
        if (existingThread && existingThread.projectID === project.id) {
          return { thread: { ...existingThread } };
        }
        const existingProject = await store.findProjectBySession(sessionID);
        if (existingProject && existingProject.coordinatorSessionID === sessionID) {
          return context.error("invalid_input", "Session is another project's coordinator", {
            reason: "session_is_coordinator",
          });
        }

        if (existingThread) {
          const previousProjectID = existingThread.projectID;
          const moved = await store.mutateThread(existingThread.id, (current) => ({
            ...current,
            projectID: project.id,
            ...(requestedTitle ? { title: requestedTitle } : {}),
            updatedAt: nowMs(),
          }));
          if (!moved) return context.error("not_found", "Session not found", { sessionID });
          await deps.clearCollisionsWithThread(previousProjectID, [moved.id]);
          await deps.syncWorkerContext(project, moved);
          await deps.syncCoordinatorContext(previousProjectID);
          await deps.syncCoordinatorContext(project.id);
          await deps.emitChange(previousProjectID, "thread_moved_out", moved.id, moved);
          await deps.emitChange(project.id, "thread_moved_in", moved.id, moved);
          await deps.drainProjectQueue(previousProjectID);
          return { thread: { ...moved } };
        }

        let sessionInfo;
        try {
          sessionInfo = await deps.session.get({ sessionID });
        } catch {
          return context.error("not_found", "Session not found", { sessionID });
        }

        const sessionTitle = readString(sessionInfo, "title")?.trim() ?? "";
        const title = requestedTitle || sessionTitle || `Sesión ${sessionID.slice(0, 8)}`;
        const model = formatModelRef(sessionInfo.model);
        const now = nowMs();
        const thread: ThreadRecord = {
          id: makeId("thr"),
          projectID: project.id,
          sessionID,
          title,
          goal: title,
          status: "idle",
          subtitle: "Sesión movida al proyecto",
          directory: sessionInfo.location.directory || project.directory,
          ...(model ? { model } : {}),
          createdAt: now,
          updatedAt: now,
        };

        await store.saveThread(thread);
        await store.mutateProject(project.id, (current) => ({ ...current, updatedAt: now }));
        await deps.syncWorkerContext(project, thread);
        await deps.syncCoordinatorContext(project.id);
        await deps.emitChange(project.id, "thread_moved_in", thread.id, thread);
        return { thread: { ...thread } };
      },
      getWorkspaceOverview: async () => {
        const overview = await deps.buildWorkspaceOverview();
        return {
          totalProjects: overview.totalProjects,
          totalWorking: overview.totalWorking,
          totalWaiting: overview.totalWaiting,
          totalReview: overview.totalReview,
          totalQueued: overview.totalQueued,
          totalSnoozed: overview.totalSnoozed,
          projects: overview.projects.map((item) => ({ ...item })),
          attentionThreads: overview.attentionThreads.map((item) => ({ ...item })),
        };
      },
      snoozeThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const durationMinutes = readNumber(rawInput, "durationMinutes");
        const note = readString(rawInput, "note");
        if (durationMinutes === undefined || !Number.isFinite(durationMinutes) || durationMinutes <= 0) {
          return context.error("invalid_input", "durationMinutes must be a positive number", {
            reason: "invalid_duration",
          });
        }
        const updated = await deps.snoozeThread({ threadID, durationMinutes, note });
        if (!updated) return context.error("not_found", "Thread not found", { threadID });
        return { thread: { ...updated } };
      },
      unsnoozeThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const updated = await deps.unsnoozeThread(threadID);
        if (!updated) return context.error("not_found", "Thread not found", { threadID });
        return { thread: { ...updated } };
      },
      readArtifactContent: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const artifactID = readString(rawInput, "artifactID") ?? "";
        const project = await store.getProject(projectID);
        if (!project) return context.error("not_found", "Project not found", { projectID });
        const artifact = project.artifacts.find((item) => item.id === artifactID);
        if (!artifact) {
          return context.error("not_found", "Artifact not found", { projectID, artifactID });
        }
        const safePath = await resolveSafeArtifactPath(project.directory, artifact.path);
        if ("error" in safePath) {
          return { artifact: { ...artifact }, content: "", truncated: false, missing: true };
        }

        let handle: fs.FileHandle | undefined;
        try {
          handle = await fs.open(safePath.resolvedPath, "r");
          const stat = await handle.stat();
          const bytesToRead = Math.min(stat.size, MAX_ARTIFACT_BYTES);
          const buffer = Buffer.alloc(bytesToRead);
          const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0);
          return {
            artifact: { ...artifact },
            content: buffer.subarray(0, bytesRead).toString("utf8"),
            truncated: stat.size > MAX_ARTIFACT_BYTES,
            missing: false,
          };
        } catch {
          return { artifact: { ...artifact }, content: "", truncated: false, missing: true };
        } finally {
          await handle?.close().catch(() => undefined);
        }
      },
      exportProjectHandoff: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const snapshot = await store.getSnapshot(projectID);
        if (!snapshot) return context.error("not_found", "Project not found", { projectID });
        return {
          markdown: buildProjectHandoffMarkdown(snapshot.project, snapshot.threads),
          suggestedFilename: `HANDOFF-${slugify(snapshot.project.name)}.md`,
        };
      },
      resolveCollision: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID")?.trim() ?? "";
        const action = readString(rawInput, "action")?.trim();
        const otherThreadID = readString(rawInput, "otherThreadID")?.trim() || undefined;
        const thread = await store.getThread(threadID);
        if (!thread) return context.error("not_found", "Thread not found", { threadID });
        if (action !== "wait" && action !== "isolate" && action !== "dismiss") {
          return context.error("invalid_input", "action must be wait, isolate, or dismiss", {
            reason: "invalid_action",
          });
        }

        if (action === "dismiss") {
          const updated = await store.mutateThread(thread.id, (current) => {
            const remaining = otherThreadID
              ? (current.collisions ?? []).filter((item) => item.otherThreadID !== otherThreadID)
              : [];
            return {
              ...current,
              collisions: remaining.length > 0 ? remaining : undefined,
              updatedAt: nowMs(),
            };
          });
          if (!updated) return context.error("not_found", "Thread not found", { threadID });
          await deps.syncCoordinatorContext(updated.projectID);
          await deps.emitChange(updated.projectID, "collision_resolved", updated.id, updated);
          return { thread: { ...updated } };
        }

        if (action === "wait") {
          const depID = otherThreadID ?? thread.collisions?.[0]?.otherThreadID;
          if (!depID) {
            return context.error(
              "invalid_input",
              "otherThreadID is required for wait action when thread has no active collision",
              { reason: "missing_other_thread" },
            );
          }
          if (depID === thread.id) {
            return context.error("invalid_input", "Thread cannot wait on itself", {
              reason: "self_dependency",
            });
          }
          const projectThreads = await store.listThreads(thread.projectID);
          if (hasDependencyCycle(projectThreads, thread.id, [...(thread.dependsOn ?? []), depID])) {
            return context.error(
              "invalid_input",
              "Adding this dependency would create a dependency cycle",
              { reason: "dependency_cycle" },
            );
          }
          if (thread.sessionID) {
            try {
              await deps.session.interrupt({ sessionID: thread.sessionID, resume: false });
            } catch {
              // Session may not be active or may be missing.
            }
          }
          const updated = await store.mutateThread(thread.id, (current) => {
            const nextDeps = new Set<string>(current.dependsOn ?? []);
            nextDeps.add(depID);
            const remaining = (current.collisions ?? []).filter(
              (item) => item.otherThreadID !== depID,
            );
            return {
              ...current,
              status: "queued",
              subtitle: "Esperando fin de hilo en colisión",
              waitingReason: undefined,
              rateLimitedUntil: undefined,
              dependsOn: [...nextDeps],
              collisions: remaining.length > 0 ? remaining : undefined,
              updatedAt: nowMs(),
            };
          });
          if (!updated) return context.error("not_found", "Thread not found", { threadID });
          await deps.clearCollisionsWithThread(updated.projectID, [updated.id]);
          await deps.syncCoordinatorContext(updated.projectID);
          await deps.emitChange(updated.projectID, "collision_resolved", updated.id, updated);
          await deps.drainProjectQueue(updated.projectID);
          const latest = (await store.getThread(updated.id)) ?? updated;
          return { thread: { ...latest } };
        }

        const project = await store.getProject(thread.projectID);
        const repoDir = project?.directory ?? thread.directory;
        const worktreeName = `${slugify(thread.title)}-${crypto.randomBytes(2).toString("hex")}`;
        const worktreeBranch = thread.branch?.trim() || `thread/${worktreeName}`;
        let worktreeDirectory: string;
        try {
          worktreeDirectory = await createGitWorktree(repoDir, worktreeName, worktreeBranch);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return context.error("invalid_input", `Failed to create git worktree: ${reason}`, {
            reason: "worktree_create_failed",
          });
        }

        const updated = await store.mutateThread(thread.id, (current) => ({
          ...current,
          worktreeDirectory,
          branch: worktreeBranch,
          isolate: true,
          collisions: undefined,
          subtitle: "Aislado en worktree",
          updatedAt: nowMs(),
        }));
        if (!updated) return context.error("not_found", "Thread not found", { threadID });

        if (updated.sessionID) {
          if (deps.session.move) {
            try {
              await deps.session.move({ sessionID: updated.sessionID, directory: worktreeDirectory });
            } catch {
              // Ignore if session move fails; worktreeDirectory is still persisted and thread notified.
            }
          }
          if (project) await deps.syncWorkerContext(project, updated);
          try {
            await deps.session.synthetic({
              sessionID: updated.sessionID,
              description: "Worktree aislado",
              text: `Este hilo se ha aislado en un nuevo git worktree para resolver una colisión de archivos:\n- Directorio: ${worktreeDirectory}\n- Rama: ${worktreeBranch}\nContinúa tus ediciones dentro de ese directorio.`,
              delivery: "queue",
              resume: false,
            });
          } catch {
            // Ignore if session cannot receive synthetic notice.
          }
        }

        await deps.clearCollisionsWithThread(updated.projectID, [updated.id]);
        await deps.syncCoordinatorContext(updated.projectID);
        await deps.emitChange(updated.projectID, "collision_resolved", updated.id, updated);
        return { thread: { ...updated } };
      },
    }),
  );
}
