import type { ProjectsRpcContext, ProjectsRpcDeps } from "./rpc-handlers-deps.ts";
import { readString } from "./server-helpers.ts";

export function createLifecycleRpcHandlers(deps: ProjectsRpcDeps) {
  return {
    archiveProject: async (rawInput: unknown, context: ProjectsRpcContext<"archiveProject">) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const snapshot = await deps.archiveProject(projectID);
      if (!snapshot) return context.error("not_found", "Project not found", { projectID });
      return { snapshot: { ...snapshot } };
    },
    unarchiveProject: async (rawInput: unknown, context: ProjectsRpcContext<"unarchiveProject">) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const snapshot = await deps.unarchiveProject(projectID);
      if (!snapshot) return context.error("not_found", "Project not found", { projectID });
      return { snapshot: { ...snapshot } };
    },
    restartCoordinator: async (rawInput: unknown, context: ProjectsRpcContext<"restartCoordinator">) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const snapshot = await deps.restartCoordinator(projectID);
      if (!snapshot) return context.error("not_found", "Project not found", { projectID });
      return { snapshot: { ...snapshot } };
    },
  };
}
