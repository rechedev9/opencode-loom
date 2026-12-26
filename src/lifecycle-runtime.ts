import type { Plugin } from "@opencode/plugin";
import { buildArchivedWorkingThreadPatch } from "./lifecycle.ts";
import {
  belongsToProject,
  modelSelectionToRef,
  parseAutomationTrigger,
  projectLocation,
  toProjectAutomationInfo,
} from "./plugin-helpers.ts";
import { COORDINATOR_AGENT_ID } from "./prompts.ts";
import type { ProjectStore } from "./store.ts";
import type { ProjectRecord, ProjectSnapshot, SuspendedAutomation } from "./types.ts";
import type { ProjectsPluginContext } from "./index.ts";

type AutomationApi = Pick<Plugin.Context["experimental"]["automation"], "create" | "list" | "delete">;

export interface LifecycleRuntimeDeps {
  readonly ctx: ProjectsPluginContext;
  readonly store: ProjectStore;
  readonly nowMs: () => number;
  readonly emitChange: (
    projectID: string,
    reason: string,
    threadID?: string,
    threadPatch?: Record<string, unknown>,
  ) => Promise<void>;
  readonly syncCoordinatorContext: (projectID: string) => Promise<void>;
  readonly automation?: AutomationApi;
}

export function createLifecycleRuntime(deps: LifecycleRuntimeDeps) {
  const { ctx, store, nowMs } = deps;

  const suspendProjectAutomations = async (project: ProjectRecord): Promise<SuspendedAutomation[]> => {
    const api = deps.automation;
    if (!api) return [];
    try {
      const all = await api.list({ directory: project.directory });
      const mine = all.filter((item) => belongsToProject(item, project));
      const suspended: SuspendedAutomation[] = [];
      for (const info of mine) {
        const summary = toProjectAutomationInfo(info, project.id);
        try {
          await api.delete({ automationID: info.id });
          suspended.push({
            name: summary.name,
            schedule: summary.schedule,
            prompt: summary.prompt,
          });
        } catch {
          /* Keep the automation if the host refuses to remove it. */
        }
      }
      return suspended;
    } catch {
      return [];
    }
  };

  const restoreProjectAutomations = async (project: ProjectRecord): Promise<void> => {
    const api = deps.automation;
    const suspended = project.suspendedAutomations ?? [];
    if (!api || suspended.length === 0) return;
    for (const item of suspended) {
      try {
        await api.create({
          sessionID: project.coordinatorSessionID,
          directory: project.directory,
          name: item.name,
          trigger: parseAutomationTrigger(item.schedule),
          action: {
            type: "prompt",
            prompt: item.prompt,
            to: { session: project.coordinatorSessionID },
          },
          state: { source: "opencode-projects", projectID: project.id },
        });
      } catch {
        /* Ignore individual automation restore failures. */
      }
    }
  };

  const rebindProjectAutomations = async (
    project: ProjectRecord,
    nextCoordinatorSessionID: string,
  ): Promise<void> => {
    const api = deps.automation;
    if (!api) return;
    try {
      const all = await api.list({ directory: project.directory });
      const mine = all.filter((item) => belongsToProject(item, project));
      for (const info of mine) {
        const summary = toProjectAutomationInfo(info, project.id);
        try {
          await api.delete({ automationID: info.id });
          await api.create({
            sessionID: nextCoordinatorSessionID,
            directory: project.directory,
            name: summary.name,
            trigger: parseAutomationTrigger(summary.schedule),
            action: {
              type: "prompt",
              prompt: summary.prompt,
              to: { session: nextCoordinatorSessionID },
            },
            state: { source: "opencode-projects", projectID: project.id },
          });
        } catch {
          /* Ignore individual automation rebind failures. */
        }
      }
    } catch {
      /* Ignore automation listing failures. */
    }
  };

  const archiveProject = async (projectID: string): Promise<ProjectSnapshot | undefined> => {
    const project = await store.getProject(projectID);
    if (!project) return undefined;
    if (project.archived === true) return store.getSnapshot(projectID);
    const now = nowMs();
    const threads = await store.listThreads(projectID);
    for (const thread of threads) {
      if (buildArchivedWorkingThreadPatch(thread, now) === undefined) continue;
      if (thread.sessionID) {
        try {
          await ctx.session.interrupt({ sessionID: thread.sessionID, resume: false });
        } catch {
          /* Session may be gone; still resolve the thread cleanly. */
        }
      }
      await store.mutateThread(thread.id, (current) => buildArchivedWorkingThreadPatch(current, now));
    }
    const suspended = await suspendProjectAutomations(project);
    const archived = await store.mutateProject(projectID, (current) => ({
      ...current,
      archived: true,
      archivedAt: now,
      ...(suspended.length > 0
        ? { suspendedAutomations: [...(current.suspendedAutomations ?? []), ...suspended] }
        : {}),
      updatedAt: now,
    }));
    if (!archived) return undefined;
    await deps.syncCoordinatorContext(projectID);
    await deps.emitChange(projectID, "project_archived");
    return store.getSnapshot(projectID);
  };

  const unarchiveProject = async (projectID: string): Promise<ProjectSnapshot | undefined> => {
    const project = await store.getProject(projectID);
    if (!project) return undefined;
    if (project.archived !== true && (project.suspendedAutomations?.length ?? 0) === 0) {
      return store.getSnapshot(projectID);
    }
    await restoreProjectAutomations(project);
    const updated = await store.mutateProject(projectID, (current) => ({
      ...current,
      archived: undefined,
      archivedAt: undefined,
      suspendedAutomations: undefined,
      updatedAt: nowMs(),
    }));
    if (!updated) return undefined;
    await deps.syncCoordinatorContext(projectID);
    await deps.emitChange(projectID, "project_unarchived");
    return store.getSnapshot(projectID);
  };

  const restartCoordinator = async (projectID: string): Promise<ProjectSnapshot | undefined> => {
    const project = await store.getProject(projectID);
    if (!project) return undefined;
    const coordinator = await ctx.session.create({
      title: project.name.trim() || project.name,
      agent: COORDINATOR_AGENT_ID,
      ...projectLocation({ directory: project.directory }),
      metadata: { source: "opencode-projects", role: "coordinator" },
    });
    const modelRef = modelSelectionToRef(project.coordinatorModel);
    if (modelRef) {
      try {
        await ctx.session.switchModel({ sessionID: coordinator.id, model: modelRef });
      } catch {
        /* Ignore if the new coordinator session cannot switch models yet. */
      }
    }
    await rebindProjectAutomations(project, coordinator.id);
    const updated = await store.mutateProject(projectID, (current) => ({
      ...current,
      coordinatorSessionID: coordinator.id,
      updatedAt: nowMs(),
    }));
    if (!updated) return undefined;
    await deps.syncCoordinatorContext(projectID);
    await deps.emitChange(projectID, "coordinator_restarted");
    return store.getSnapshot(projectID);
  };

  return { archiveProject, unarchiveProject, restartCoordinator };
}

export type LifecycleRuntime = ReturnType<typeof createLifecycleRuntime>;
