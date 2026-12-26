import fs from "node:fs/promises";
import { normalizeOptionalText } from "./forms.ts";
import { buildProjectHandoffMarkdown } from "./handoff.ts";
import { parseProjectNotificationSetting } from "./lifecycle.ts";
import { COORDINATOR_AGENT_ID } from "./prompts.ts";
import {
  mergeProjectModelTiers,
  parseContextKind,
  parsePositiveIntOption,
  toModelSelection,
  type ProjectsRpcContext,
  type ProjectsRpcDeps,
} from "./rpc-handlers-deps.ts";
import { resolveSafeArtifactPath } from "./security.ts";
import { isThreadStartMode } from "./suggestions.ts";
import {
  formatModelRef,
  makeId,
  parseModelRef,
  prop,
  readBool,
  readNumber,
  readString,
  readStringArray,
  shortPath,
  slugify,
} from "./server-helpers.ts";
import { aggregateProjectUsage } from "./server-usage.ts";
import type {
  ModelSelection,
  ProjectRecord,
  ThreadRecord,
  TokenCostSummary,
} from "./types.ts";

const MAX_ARTIFACT_BYTES = 65536;

export function createProjectRpcHandlers(deps: ProjectsRpcDeps) {
  const { store, nowMs } = deps;
  return {
    listProjects: async () => {
      const projects = await store.listSummaries();
      return { projects: projects.map((item) => ({ ...item })) };
    },
    getProject: async (rawInput: unknown) => {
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
    createProject: async (rawInput: unknown, context: ProjectsRpcContext<"createProject">) => {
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
    updateProject: async (rawInput: unknown, context: ProjectsRpcContext<"updateProject">) => {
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
      const allowExternalAccess = readBool(rawInput, "allowExternalAccess");
      const maxConcurrentRaw = readNumber(rawInput, "maxConcurrentThreads");
      const verifyCommandInput = readString(rawInput, "verifyCommand");
      const verifyTimeoutRaw = readNumber(rawInput, "verifyTimeoutMs");
      const autoFixCi = readBool(rawInput, "autoFixCi");
      const autoEscalateTier = readBool(rawInput, "autoEscalateTier");
      const autoContinueAfterLimit = readBool(rawInput, "autoContinueAfterLimit");
      const notifications = parseProjectNotificationSetting(readString(rawInput, "notifications"));
      const threadStartModeInput = readString(rawInput, "threadStartMode");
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

      const updated = await store.mutateProject(projectID, (project) => {
        const nextAllowCrossProjectMessaging =
          allowCrossProjectMessaging !== undefined
            ? allowCrossProjectMessaging
            : project.allowCrossProjectMessaging;
        return {
          ...project,
          name: name !== undefined ? name.trim() || project.name : project.name,
          goal: goal !== undefined ? goal.trim() : project.goal,
          instructions: instructions !== undefined ? instructions.trim() : project.instructions,
          pinned: pinned ?? project.pinned,
          paused: paused ?? project.paused,
          icon: iconInput === undefined ? project.icon : iconInput.trim() || undefined,
          color: colorInput === undefined ? project.color : colorInput.trim() || undefined,
          maxConcurrentThreads: parsePositiveIntOption(maxConcurrentRaw, project.maxConcurrentThreads),
          coordinatorModel: resolveModelOpt(coordinatorModelInput, project.coordinatorModel),
          threadModel: resolveModelOpt(threadModelInput, project.threadModel),
          modelTiers:
            rawModelTiers === undefined
              ? project.modelTiers
              : mergeProjectModelTiers(project.modelTiers, rawModelTiers),
          allowCrossProjectMessaging: nextAllowCrossProjectMessaging,
          allowExternalAccess:
            allowExternalAccess !== undefined ? allowExternalAccess : project.allowExternalAccess,
          crossProjectAllowList:
            nextAllowCrossProjectMessaging === false ? undefined : project.crossProjectAllowList,
          verifyCommand:
            verifyCommandInput === undefined
              ? project.verifyCommand
              : verifyCommandInput.trim() || undefined,
          verifyTimeoutMs: parsePositiveIntOption(verifyTimeoutRaw, project.verifyTimeoutMs),
          autoFixCi: autoFixCi !== undefined ? autoFixCi : project.autoFixCi,
          autoEscalateTier:
            autoEscalateTier !== undefined ? autoEscalateTier : project.autoEscalateTier,
          autoContinueAfterLimit:
            autoContinueAfterLimit !== undefined
              ? autoContinueAfterLimit
              : project.autoContinueAfterLimit,
          notifications: notifications !== undefined ? notifications : project.notifications,
          threadStartMode:
            threadStartModeInput !== undefined && isThreadStartMode(threadStartModeInput)
              ? threadStartModeInput
              : project.threadStartMode,
          updatedAt: nowMs(),
        };
      });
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
      if (updated.archived !== true && (maxConcurrentRaw !== undefined || paused === false)) {
        await deps.drainProjectQueue(updated.id);
      }
      const snapshot = await store.getSnapshot(updated.id);
      if (!snapshot) {
        return context.error("not_found", "Project not found", { projectID: updated.id });
      }
      return { snapshot: { ...snapshot } };
    },
    deleteProject: async (rawInput: unknown) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const existing = await store.getProject(projectID);
      if (!existing) return { deleted: false };
      await store.deleteProject(projectID);
      await deps.emitChange(projectID, "project_deleted");
      return { deleted: true };
    },
    writeMemory: async (rawInput: unknown, context: ProjectsRpcContext<"writeMemory">) => {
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
    deleteMemory: async (rawInput: unknown, context: ProjectsRpcContext<"deleteMemory">) => {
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
    adoptSession: async (rawInput: unknown, context: ProjectsRpcContext<"adoptSession">) => {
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

      const sessionInfo = await deps.session.get({ sessionID }).catch(() => undefined);
      if (!sessionInfo) {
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
    getProjectUsage: async (rawInput: unknown, context: ProjectsRpcContext<"getProjectUsage">) => {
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
    addContextItem: async (rawInput: unknown, context: ProjectsRpcContext<"addContextItem">) => {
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
    removeContextItem: async (rawInput: unknown, context: ProjectsRpcContext<"removeContextItem">) => {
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
    listAutomations: async (rawInput: unknown, context: ProjectsRpcContext<"listAutomations">) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const project = await store.getProject(projectID);
      if (!project) return context.error("not_found", "Project not found", { projectID });
      const result = await deps.listProjectAutomations(project);
      return {
        automations: result.automations.map((item) => ({ ...item })),
        supported: result.supported,
      };
    },
    createAutomation: async (rawInput: unknown, context: ProjectsRpcContext<"createAutomation">) => {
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
    deleteAutomation: async (rawInput: unknown) => {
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
    refreshPrStatus: async (rawInput: unknown, context: ProjectsRpcContext<"refreshPrStatus">) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const threadID = readString(rawInput, "threadID")?.trim() || undefined;
      const result = await deps.refreshProjectPrStatus(projectID, threadID);
      if (!result) return context.error("not_found", "Project not found", { projectID });
      return result;
    },
    moveSessionToProject: async (
      rawInput: unknown,
      context: ProjectsRpcContext<"moveSessionToProject">,
    ) => {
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

      const sessionInfo = await deps.session.get({ sessionID }).catch(() => undefined);
      if (!sessionInfo) {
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
    readArtifactContent: async (rawInput: unknown, context: ProjectsRpcContext<"readArtifactContent">) => {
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
    exportProjectHandoff: async (
      rawInput: unknown,
      context: ProjectsRpcContext<"exportProjectHandoff">,
    ) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const snapshot = await store.getSnapshot(projectID);
      if (!snapshot) return context.error("not_found", "Project not found", { projectID });
      return {
        markdown: buildProjectHandoffMarkdown(snapshot.project, snapshot.threads),
        suggestedFilename: `HANDOFF-${slugify(snapshot.project.name)}.md`,
      };
    },
  };
}

export type ProjectRpcHandlers = ReturnType<typeof createProjectRpcHandlers>;
